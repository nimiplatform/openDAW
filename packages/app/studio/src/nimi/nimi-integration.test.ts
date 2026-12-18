import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"
import {
    NIMI_CONNECTION_REQUIRED_REASON_CODE,
    type NimiAppScope,
    type NimiShellElement,
    type NimiShellSlotState
} from "@nimiplatform/app-shell"
import {
    isNimiStorageNotFoundError,
    type NimiLocalAppScenarioJob,
    type NimiLocalAppTextTurnEvent
} from "@nimiplatform/sdk/app"
import {
    getNimiSessionSnapshot,
    initNimiSessionController,
    isNimiAiSlotReady,
    onNimiScopeCleared,
    registerActiveNimiTask,
    requestNimiRuntime,
    resetNimiSessionControllerForTests,
    setNimiRuntimeHooksForTests
} from "./session"
import {buildProducerSystemPrompt, type ProjectMusicalContext} from "./project-context"
import {streamProducerTurn} from "./ai-producer"
import {generateMusicLoop} from "./ai-music"
import {inferAudioUploadMime, separateAudioStems} from "./ai-separate"
import {
    ARCHIVE_INDEX_PATH,
    computePrefixedSha256,
    deleteArchivedProject,
    listArchivedProjects,
    loadProjectBundleFromArchive,
    type ProjectArchiveStorageSurface,
    saveProjectBundleToArchive
} from "./project-archive"

class FakeShellElement extends EventTarget {
    scope: NimiAppScope | null = null
    slots = new Map<string, NimiShellSlotState>()
    getSlotState(slotId: string): NimiShellSlotState | null {
        return this.slots.get(slotId) ?? null
    }
}

const createMockScope = (overrides: {
    readonly viewKey?: string
    readonly streamTurn?: ReturnType<typeof vi.fn>
    readonly scenarioJobsSubmit?: ReturnType<typeof vi.fn>
    readonly scenarioJobsGet?: ReturnType<typeof vi.fn>
    readonly scenarioJobsSubscribe?: ReturnType<typeof vi.fn>
    readonly scenarioJobsCancel?: ReturnType<typeof vi.fn>
    readonly artifactsRead?: ReturnType<typeof vi.fn>
    readonly artifactsUploadStream?: ReturnType<typeof vi.fn>
} = {}): { scope: NimiAppScope, controller: AbortController } => {
    const controller = new AbortController()
    const scope = {
        viewKey: overrides.viewKey ?? "view-acct-1",
        signal: controller.signal,
        features: {modelSettings: true, localAgents: false, agentManagement: false},
        client: {
            ai: {
                text: {
                    streamTurn: overrides.streamTurn ?? vi.fn()
                },
                scenarioJobs: {
                    submit: overrides.scenarioJobsSubmit ?? vi.fn(),
                    get: overrides.scenarioJobsGet ?? vi.fn(),
                    subscribe: overrides.scenarioJobsSubscribe ?? vi.fn(),
                    cancel: overrides.scenarioJobsCancel ?? vi.fn().mockResolvedValue({job: {status: "canceled"}}),
                    lookupSubmission: vi.fn()
                },
                artifacts: {
                    read: overrides.artifactsRead ?? vi.fn(),
                    upload: vi.fn(),
                    uploadStream: overrides.artifactsUploadStream ?? vi.fn()
                }
            }
        }
    } as unknown as NimiAppScope
    return {scope, controller}
}

const createMemoryStorage = (): {
    readonly storage: ProjectArchiveStorageSurface
    readonly jsonDocs: Map<string, unknown>
    readonly assetBlobs: Map<string, { bytes: Uint8Array, sha256: string, mediaType?: string }>
} => {
    const jsonDocs = new Map<string, unknown>()
    const assetBlobs = new Map<string, { bytes: Uint8Array, sha256: string, mediaType?: string }>()
    const makeBridgeNotFound = () => {
        const error = new Error("not-found") as Error & { code: string }
        error.name = "BridgeError"
        error.code = "not-found"
        return error
    }
    const storage: ProjectArchiveStorageSurface = {
        readJson: vi.fn(async (relativePath: string) => {
            if (!jsonDocs.has(relativePath)) {
                throw makeBridgeNotFound()
            }
            const value = jsonDocs.get(relativePath)
            const serialized = JSON.stringify(value)
            return {value: JSON.parse(serialized), sizeBytes: serialized.length}
        }),
        writeJson: vi.fn(async (relativePath: string, value: unknown) => {
            const serialized = JSON.stringify(value)
            jsonDocs.set(relativePath, JSON.parse(serialized))
            return {value: JSON.parse(serialized), sizeBytes: serialized.length}
        }),
        assets: {
            stat: vi.fn(async (relativePath: string) => {
                const entry = assetBlobs.get(relativePath)
                if (!entry) {throw makeBridgeNotFound()}
                return {
                    relativePath,
                    mediaType: entry.mediaType,
                    sizeBytes: entry.bytes.byteLength,
                    sha256: entry.sha256,
                    createdAt: "2026-12-18T00:00:00.000Z",
                    updatedAt: "2026-12-18T00:00:00.000Z"
                }
            }),
            list: vi.fn(async ({prefix}: { prefix: string }) => ({
                assets: [...assetBlobs.entries()]
                    .filter(([path]) => path.startsWith(prefix))
                    .map(([relativePath, entry]) => ({
                        relativePath,
                        mediaType: entry.mediaType,
                        sizeBytes: entry.bytes.byteLength,
                        sha256: entry.sha256,
                        createdAt: "2026-12-18T00:00:00.000Z",
                        updatedAt: "2026-12-18T00:00:00.000Z"
                    })),
                nextCursor: ""
            })),
            write: vi.fn(async ({relativePath, body, mediaType}: {
                relativePath: string
                body: Uint8Array | Blob | AsyncIterable<Uint8Array>
                mediaType?: string
            }) => {
                let bytes: Uint8Array
                if (body instanceof Uint8Array) {
                    bytes = new Uint8Array(body)
                } else if (body instanceof Blob) {
                    bytes = new Uint8Array(await body.arrayBuffer())
                } else {
                    const chunks: Array<Uint8Array> = []
                    let total = 0
                    for await (const chunk of body) {
                        chunks.push(chunk)
                        total += chunk.byteLength
                    }
                    bytes = new Uint8Array(total)
                    let offset = 0
                    for (const chunk of chunks) {
                        bytes.set(chunk, offset)
                        offset += chunk.byteLength
                    }
                }
                const sha256 = await computePrefixedSha256(bytes)
                assetBlobs.set(relativePath, {bytes, sha256, mediaType})
                return {
                    relativePath,
                    mediaType,
                    sizeBytes: bytes.byteLength,
                    sha256,
                    createdAt: "2026-12-18T00:00:00.000Z",
                    updatedAt: "2026-12-18T00:00:00.000Z"
                }
            }),
            read: vi.fn(async ({relativePath}: { relativePath: string }) => {
                const entry = assetBlobs.get(relativePath)
                if (!entry) {throw makeBridgeNotFound()}
                const body: AsyncIterable<Uint8Array> = {
                    async *[Symbol.asyncIterator]() {
                        yield entry.bytes
                    }
                }
                return {
                    asset: {
                        relativePath,
                        mediaType: entry.mediaType,
                        sizeBytes: entry.bytes.byteLength,
                        sha256: entry.sha256,
                        createdAt: "2026-12-18T00:00:00.000Z",
                        updatedAt: "2026-12-18T00:00:00.000Z"
                    },
                    range: {offset: 0, length: entry.bytes.byteLength, totalSize: entry.bytes.byteLength},
                    body
                }
            }),
            remove: vi.fn(async (relativePath: string) => {
                if (!assetBlobs.has(relativePath)) {
                    throw makeBridgeNotFound()
                }
                assetBlobs.delete(relativePath)
                return {removed: true}
            })
        }
    }
    return {storage, jsonDocs, assetBlobs}
}

describe("openDAW Nimi integration", () => {
    beforeEach(() => {
        resetNimiSessionControllerForTests()
    })

    afterEach(() => {
        resetNimiSessionControllerForTests()
    })

    describe("passive guest-preview startup and scope lifecycle", () => {
        it("stays silent in guest mode on startup without invoking requireNimiRuntime", () => {
            const fakeShell = new FakeShellElement()
            const requireRuntime = vi.fn()
            setNimiRuntimeHooksForTests({
                getShell: () => fakeShell as unknown as NimiShellElement,
                requireRuntime
            })

            initNimiSessionController()

            expect(requireRuntime).not.toHaveBeenCalled()
            expect(getNimiSessionSnapshot().connected).toBe(false)
        })

        it("returns quietly on connection-required when user triggers AI or storage while disconnected", async () => {
            const requireRuntime = vi.fn().mockResolvedValue({
                ok: false,
                reason: "disconnected",
                reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
                prompted: true,
                slotId: "producer"
            })
            setNimiRuntimeHooksForTests({requireRuntime})

            const guard = await requestNimiRuntime({
                feature: "Nimi PC Project Archive",
                action: "storage"
            })
            expect(guard).toEqual({
                ok: false,
                connectionRequired: true,
                reason: "disconnected",
                reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
                prompted: true,
                slotId: "producer"
            })

            const result = await streamProducerTurn({
                prompt: "Suggest a chord progression",
                projectContext: {
                    hasProject: false,
                    projectName: "No open project",
                    bpm: null,
                    signature: null,
                    loopEnabled: false,
                    tracks: []
                }
            })

            expect(requireRuntime).toHaveBeenCalledWith({
                feature: "AI Music Producer",
                action: "ai",
                slotId: "producer"
            })
            expect(result).toEqual({status: "connection-required"})
        })

        it("aborts in-flight AI tasks on transient disconnect without clearing retained user/archive state", () => {
            const fakeShell = new FakeShellElement()
            const {scope: scopeA} = createMockScope({viewKey: "acct-A"})
            fakeShell.scope = scopeA

            const cleared = vi.fn()
            const cancelInFlight = vi.fn()
            onNimiScopeCleared(cleared)
            registerActiveNimiTask(cancelInFlight)

            setNimiRuntimeHooksForTests({
                getShell: () => fakeShell as unknown as NimiShellElement
            })
            initNimiSessionController()
            expect(getNimiSessionSnapshot()).toEqual({
                connected: true,
                sessionId: "acct-A",
                retained: false,
                lastEvent: "connected"
            })

            // Transient disconnect aborts active AI tasks ONLY — does NOT clear private caches or DAW state.
            fakeShell.scope = null
            fakeShell.dispatchEvent(new CustomEvent("nimi:scope-change", {
                detail: {
                    scope: null,
                    viewKey: "acct-A",
                    retained: true,
                    reason: "transient-disconnect"
                }
            }))
            expect(cancelInFlight).toHaveBeenCalledTimes(1)
            expect(cleared).not.toHaveBeenCalled()
            expect(getNimiSessionSnapshot()).toEqual({
                connected: false,
                sessionId: "acct-A",
                retained: true,
                lastEvent: "transient-disconnect"
            })

            // Same-account reconnect after transient disconnect preserves cached state.
            fakeShell.scope = scopeA
            fakeShell.dispatchEvent(new CustomEvent("nimi:scope-change", {
                detail: {
                    scope: scopeA,
                    viewKey: "acct-A",
                    retained: false,
                    reason: "connected"
                }
            }))
            expect(cleared).not.toHaveBeenCalled()
            expect(getNimiSessionSnapshot()).toEqual({
                connected: true,
                sessionId: "acct-A",
                retained: false,
                lastEvent: "connected"
            })
        })

        it("clears private account archive caches on explicit sign-out, account switch, and nimi:revoked", () => {
            const fakeShell = new FakeShellElement()
            const {scope: scopeA} = createMockScope({viewKey: "acct-A"})
            const {scope: scopeB} = createMockScope({viewKey: "acct-B"})
            fakeShell.scope = scopeA
            const cleared = vi.fn()
            onNimiScopeCleared(cleared)

            setNimiRuntimeHooksForTests({
                getShell: () => fakeShell as unknown as NimiShellElement
            })
            initNimiSessionController()
            expect(getNimiSessionSnapshot().connected).toBe(true)
            expect(getNimiSessionSnapshot().sessionId).toBe("acct-A")

            // Account switch clears previous session caches.
            fakeShell.scope = scopeB
            fakeShell.dispatchEvent(new CustomEvent("nimi:scope-change", {
                detail: {
                    scope: scopeB,
                    viewKey: "acct-B",
                    retained: false,
                    reason: "session-changed"
                }
            }))
            expect(cleared).toHaveBeenCalledTimes(1)
            expect(getNimiSessionSnapshot().sessionId).toBe("acct-B")
            expect(getNimiSessionSnapshot().lastEvent).toBe("switched")

            // Explicit sign-out clears private archive caches.
            fakeShell.scope = null
            fakeShell.dispatchEvent(new CustomEvent("nimi:scope-change", {
                detail: {
                    scope: null,
                    viewKey: null,
                    retained: false,
                    reason: "signed-out"
                }
            }))
            expect(cleared).toHaveBeenCalledTimes(2)
            expect(getNimiSessionSnapshot()).toEqual({
                connected: false,
                sessionId: null,
                retained: false,
                lastEvent: "disconnected"
            })

            // Reconnect then revoke clears caches and transitions to revoked.
            fakeShell.scope = scopeB
            fakeShell.dispatchEvent(new CustomEvent("nimi:scope-change", {
                detail: {scope: scopeB, viewKey: "acct-B", retained: false, reason: "connected"}
            }))
            fakeShell.scope = null
            fakeShell.dispatchEvent(new CustomEvent("nimi:revoked"))
            expect(cleared).toHaveBeenCalledTimes(3)
            expect(getNimiSessionSnapshot().connected).toBe(false)
            expect(getNimiSessionSnapshot().lastEvent).toBe("revoked")
        })

        it("evaluates AI slot readiness via official isNimiSlotReady helper", () => {
            const fakeShell = new FakeShellElement()
            fakeShell.slots.set("producer", {
                slotId: "producer",
                capabilityContract: "text.generate",
                label: "AI Music Producer",
                modelName: "qwen",
                source: "local",
                posture: "local-configured",
                ready: true
            })
            fakeShell.slots.set("compose", {
                slotId: "compose",
                capabilityContract: "music.generate",
                label: "AI Loop Generator",
                modelName: "",
                source: "unset",
                posture: "unconfigured",
                ready: false
            })
            setNimiRuntimeHooksForTests({
                getShell: () => fakeShell as unknown as NimiShellElement
            })

            expect(isNimiAiSlotReady("producer")).toBe(true)
            expect(isNimiAiSlotReady("compose")).toBe(false)
            expect(isNimiAiSlotReady("separate")).toBe(false)
        })
    })

    describe("AI Music Producer (producer slot, text.generate)", () => {
        it("streams deltas with live project musical context and returns completion usage", async () => {
            const events: ReadonlyArray<NimiLocalAppTextTurnEvent> = [
                {type: "delta", sequence: "1", traceId: "tr-1", itemIndex: 0, text: "Try Fm9 -> "},
                {type: "delta", sequence: "2", traceId: "tr-1", itemIndex: 0, text: "Bbm7 -> Eb9 -> Abmaj7."},
                {
                    type: "completed",
                    sequence: "3",
                    traceId: "tr-1",
                    finishReason: "stop",
                    usage: {promptTokens: 40, completionTokens: 16, totalTokens: 56}
                }
            ]
            const cancelSpy = vi.fn().mockResolvedValue(undefined)
            const streamTurn = vi.fn().mockResolvedValue({
                cancel: cancelSpy,
                async *[Symbol.asyncIterator]() {
                    for (const ev of events) {yield ev}
                }
            })
            const {scope} = createMockScope({streamTurn})
            setNimiRuntimeHooksForTests({
                requireRuntime: vi.fn().mockResolvedValue({ok: true, scope})
            })

            const context: ProjectMusicalContext = {
                hasProject: true,
                projectName: "Midnight Synthwave",
                bpm: 118,
                signature: "4/4",
                loopEnabled: true,
                tracks: [{label: "Vaporisateur Lead", type: "instrument", muted: false, soloed: false}]
            }
            const deltas: Array<string> = []
            const result = await streamProducerTurn({
                prompt: "Give me an 8-bar progression",
                projectContext: context,
                onDelta: delta => deltas.push(delta)
            })

            expect(buildProducerSystemPrompt(context)).toContain("Midnight Synthwave")
            expect(buildProducerSystemPrompt(context)).toContain("118 BPM")
            expect(streamTurn).toHaveBeenCalledTimes(1)
            expect(streamTurn.mock.calls[0][0].selection).toEqual({slotId: "producer"})
            expect(deltas).toEqual(["Try Fm9 -> ", "Bbm7 -> Eb9 -> Abmaj7."])
            expect(result).toEqual({
                status: "completed",
                text: "Try Fm9 -> Bbm7 -> Eb9 -> Abmaj7.",
                finishReason: "stop",
                usage: {promptTokens: 40, completionTokens: 16, totalTokens: 56},
                traceId: "tr-1"
            })
        })

        it("cancels stream cleanly when AbortSignal aborts", async () => {
            const abortController = new AbortController()
            const cancelSpy = vi.fn().mockResolvedValue(undefined)
            const streamTurn = vi.fn().mockResolvedValue({
                cancel: cancelSpy,
                async *[Symbol.asyncIterator]() {
                    yield {type: "delta", sequence: "1", traceId: "tr-2", itemIndex: 0, text: "Partial..."}
                    abortController.abort()
                    yield {type: "delta", sequence: "2", traceId: "tr-2", itemIndex: 0, text: "Ignored"}
                }
            })
            const {scope} = createMockScope({streamTurn})
            setNimiRuntimeHooksForTests({
                requireRuntime: vi.fn().mockResolvedValue({ok: true, scope})
            })

            const result = await streamProducerTurn({
                prompt: "Write a bridge",
                projectContext: {
                    hasProject: false,
                    projectName: "No open project",
                    bpm: null,
                    signature: null,
                    loopEnabled: false,
                    tracks: []
                },
                signal: abortController.signal
            })

            expect(result.status).toBe("canceled")
            if (result.status === "canceled") {
                expect(result.partialText).toBe("Partial...")
            }
            expect(cancelSpy).toHaveBeenCalled()
        })
    })

    describe("AI Loop & Backing Track Generator (compose slot, music.generate)", () => {
        it("submits music-generate job, observes completion, and downloads mix artifact", async () => {
            const wavBytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4])
            const runningJob = {
                jobId: "job-music-1",
                scenarioType: "music-generate",
                status: "running",
                progressPercent: 25,
                progressCurrentStep: 1,
                progressTotalSteps: 4,
                reasonCode: "",
                reasonDetail: "",
                artifacts: [],
                traceId: "trace-m1",
                createdAt: null,
                updatedAt: null
            } as unknown as NimiLocalAppScenarioJob
            const completedJob = {
                ...runningJob,
                status: "completed",
                progressPercent: 100,
                musicGeneration: {
                    mixArtifactId: "art-mix-1",
                    termination: "model-end",
                    audioInfo: {sampleRateHz: 48000, channels: 2, frameCount: 48000, durationMs: 1000}
                }
            } as unknown as NimiLocalAppScenarioJob

            const submit = vi.fn().mockResolvedValue({job: runningJob})
            const subscribe = vi.fn().mockResolvedValue({
                cancel: vi.fn().mockResolvedValue(undefined),
                async *[Symbol.asyncIterator]() {
                    yield {eventType: "running", sequence: "1", traceId: "t1", timestamp: null, job: runningJob}
                    yield {eventType: "completed", sequence: "2", traceId: "t1", timestamp: null, job: completedJob}
                }
            })
            const read = vi.fn().mockResolvedValue({bytes: wavBytes, mimeType: "audio/wav", sizeBytes: wavBytes.byteLength})
            const {scope} = createMockScope({
                scenarioJobsSubmit: submit,
                scenarioJobsSubscribe: subscribe,
                artifactsRead: read
            })
            setNimiRuntimeHooksForTests({
                requireRuntime: vi.fn().mockResolvedValue({ok: true, scope})
            })

            const progressSeen: Array<number> = []
            const result = await generateMusicLoop({
                prompt: "120 BPM warm analog bass loop",
                durationSeconds: 16,
                instrumental: true,
                onProgress: p => progressSeen.push(p.progressPercent)
            })

            expect(submit).toHaveBeenCalledWith(
                {
                    type: "music-generate",
                    prompt: "120 BPM warm analog bass loop",
                    lyrics: "",
                    instrumental: true,
                    durationSeconds: 16
                },
                {selection: {slotId: "compose"}}
            )
            expect(read).toHaveBeenCalledWith("art-mix-1")
            expect(progressSeen).toEqual([25, 25, 100])
            expect(result.status).toBe("completed")
            if (result.status === "completed") {
                expect(result.bytes).toEqual(wavBytes)
                expect(result.audioInfo?.sampleRateHz).toBe(48000)
            }
        })

        it("cancels remote music-generate job when AbortSignal aborts", async () => {
            const abortController = new AbortController()
            const runningJob = {
                jobId: "job-music-cancel",
                scenarioType: "music-generate",
                status: "running",
                progressPercent: 10,
                progressCurrentStep: 0,
                progressTotalSteps: 4,
                reasonCode: "",
                reasonDetail: "",
                artifacts: [],
                traceId: "trace-mc",
                createdAt: null,
                updatedAt: null
            } as unknown as NimiLocalAppScenarioJob

            const cancelJob = vi.fn().mockResolvedValue({job: {...runningJob, status: "canceled"}})
            const subscribe = vi.fn().mockResolvedValue({
                cancel: vi.fn().mockResolvedValue(undefined),
                async *[Symbol.asyncIterator]() {
                    yield {eventType: "running", sequence: "1", traceId: "t1", timestamp: null, job: runningJob}
                    abortController.abort()
                    yield {eventType: "running", sequence: "2", traceId: "t1", timestamp: null, job: runningJob}
                }
            })
            const {scope} = createMockScope({
                scenarioJobsSubmit: vi.fn().mockResolvedValue({job: runningJob}),
                scenarioJobsSubscribe: subscribe,
                scenarioJobsCancel: cancelJob
            })
            setNimiRuntimeHooksForTests({
                requireRuntime: vi.fn().mockResolvedValue({ok: true, scope})
            })

            const result = await generateMusicLoop({
                prompt: "Lo-fi piano loop",
                signal: abortController.signal
            })

            expect(result.status).toBe("canceled")
            expect(cancelJob).toHaveBeenCalledWith("job-music-cancel", "user_cancelled")
        })
    })

    describe("AI Stem Separator (separate slot, audio.separate)", () => {
        it("uploads audio via uploadStream, submits audio-separate, and downloads all separated stems", async () => {
            expect(inferAudioUploadMime("track.mp3")).toBe("audio/mpeg")
            expect(inferAudioUploadMime("loop.flac")).toBe("audio/flac")
            expect(inferAudioUploadMime("vocal.wav", "audio/x-wav")).toBe("audio/wav")

            const sourceBytes = new Uint8Array([1, 2, 3, 4, 5, 6])
            const uploadStream = vi.fn(async ({body}: { body: AsyncIterable<Uint8Array> }) => {
                let total = 0
                for await (const chunk of body) {total += chunk.byteLength}
                expect(total).toBe(sourceBytes.byteLength)
                return {artifactId: "art-src-1", sizeBytes: total, mimeType: "audio/wav"}
            })

            const completedJob = {
                jobId: "job-sep-1",
                scenarioType: "audio-separate",
                status: "completed",
                progressPercent: 100,
                progressCurrentStep: 1,
                progressTotalSteps: 1,
                reasonCode: "",
                reasonDetail: "",
                artifacts: [],
                traceId: "trace-sep-1",
                createdAt: null,
                updatedAt: null,
                audioSeparation: {
                    vocalsArtifactId: "art-vocals",
                    backgroundArtifactId: "art-bg",
                    instrumentParts: [
                        {kind: "DRUMS", artifactId: "art-drums"},
                        {kind: "BASS", artifactId: "art-bass"},
                        {kind: "OTHER", artifactId: "art-other"}
                    ]
                }
            } as unknown as NimiLocalAppScenarioJob

            const submit = vi.fn().mockResolvedValue({job: completedJob})
            const read = vi.fn(async (id: string) => ({
                bytes: new TextEncoder().encode(id),
                mimeType: "audio/wav",
                sizeBytes: id.length
            }))

            const {scope} = createMockScope({
                artifactsUploadStream: uploadStream,
                scenarioJobsSubmit: submit,
                artifactsRead: read
            })
            setNimiRuntimeHooksForTests({
                requireRuntime: vi.fn().mockResolvedValue({ok: true, scope})
            })

            const result = await separateAudioStems({
                fileName: "song.wav",
                mimeType: "audio/wav",
                bytes: sourceBytes,
                includeInstrumentParts: true
            })

            expect(uploadStream).toHaveBeenCalledTimes(1)
            expect(submit).toHaveBeenCalledWith(
                {
                    type: "audio-separate",
                    mimeType: "audio/wav",
                    inputs: [{
                        role: "source",
                        mediaKind: "audio",
                        ref: {artifactId: "art-src-1", displayName: "song.wav"}
                    }],
                    includeInstrumentParts: true
                },
                {selection: {slotId: "separate"}}
            )
            expect(result.status).toBe("completed")
            if (result.status === "completed") {
                expect(result.stems.map(s => s.name)).toEqual(["vocals", "drums", "bass", "other", "background"])
            }
        })
    })

    describe("Nimi PC Project Archive (storage.assets + isNimiStorageNotFoundError)", () => {
        it("detects Nimi storage not-found errors via official SDK isNimiStorageNotFoundError", () => {
            expect(isNimiStorageNotFoundError({name: "BridgeError", code: "not-found", message: "not-found"})).toBe(true)
            expect(isNimiStorageNotFoundError({reasonCode: "APP_STORAGE_ENTRY_NOT_FOUND"})).toBe(true)
            expect(isNimiStorageNotFoundError({code: "NOT_FOUND"})).toBe(true)
            expect(isNimiStorageNotFoundError({grpcCode: 5})).toBe(true)
            expect(isNimiStorageNotFoundError({name: "BridgeError", code: "permission-denied", message: "forbidden"})).toBe(false)
            expect(isNimiStorageNotFoundError(null)).toBe(false)
        })

        it("returns empty list on cold archive BridgeError: not-found and round-trips .odb archive entries", async () => {
            const {storage, jsonDocs} = createMemoryStorage()

            // First read against cold storage hits BridgeError: not-found -> []
            expect(await listArchivedProjects(storage)).toEqual([])

            const bundleBytes = new TextEncoder().encode("PK\x03\x04fake-opendaw-bundle-bytes")
            const saved = await saveProjectBundleToArchive(storage, {
                id: "midnight-groove",
                name: "Midnight Groove",
                bundleBytes,
                bpm: 124,
                trackCount: 5,
                now: "2026-12-18T08:00:00.000Z"
            })

            expect(saved.entry.id).toBe("midnight-groove")
            expect(saved.entry.sizeBytes).toBe(bundleBytes.byteLength)
            expect(saved.entry.relativePath).toBe("opendaw/v1/projects/midnight-groove.odb")
            expect(jsonDocs.has(ARCHIVE_INDEX_PATH)).toBe(true)

            const listed = await listArchivedProjects(storage)
            expect(listed).toHaveLength(1)
            expect(listed[0].name).toBe("Midnight Groove")

            const loadedBytes = await loadProjectBundleFromArchive(storage, listed[0])
            expect(loadedBytes).toEqual(bundleBytes)

            // Integrity check fails closed if sha256 mismatches
            await expect(loadProjectBundleFromArchive(storage, {
                relativePath: listed[0].relativePath,
                sha256: "sha256:0000000000000000000000000000000000000000000000000000000000000000"
            })).rejects.toThrow(/integrity check failed/i)

            // Delete removes asset and index entry
            const afterDelete = await deleteArchivedProject(storage, "midnight-groove")
            expect(afterDelete).toEqual([])
            expect(await listArchivedProjects(storage)).toEqual([])
        })
    })
})
