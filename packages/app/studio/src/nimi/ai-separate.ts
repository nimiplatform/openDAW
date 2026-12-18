import type {NimiLocalAppArtifactStreamInput} from "@nimiplatform/sdk/app"
import {awaitScenarioJobCompletion, readArtifactBytesFromJob, type ScenarioJobProgress} from "./scenario-runner"
import {registerActiveNimiTask, requestNimiRuntime} from "./session"

export const SEPARATE_SLOT_ID = "separate"

const UPLOAD_CHUNK_BYTES = 256 * 1024

export type AudioUploadMime = Extract<
    NimiLocalAppArtifactStreamInput["mimeType"],
    "audio/wav" | "audio/mpeg" | "audio/flac" | "audio/ogg" | "audio/mp4" | "audio/aac" | "audio/webm"
>

export type SeparatedAudioStem = {
    readonly name: string
    readonly artifactId: string
    readonly mimeType: string
    readonly bytes: Uint8Array
}

export type AudioSeparateResult =
    | {
        readonly status: "completed"
        readonly jobId: string
        readonly stems: ReadonlyArray<SeparatedAudioStem>
    }
    | {
        readonly status: "connection-required"
    }
    | {
        readonly status: "canceled"
    }
    | {
        readonly status: "failed"
        readonly error: string
    }

const SUPPORTED_AUDIO_MIMES: ReadonlySet<AudioUploadMime> = new Set([
    "audio/wav",
    "audio/mpeg",
    "audio/flac",
    "audio/ogg",
    "audio/mp4",
    "audio/aac",
    "audio/webm"
])

export const inferAudioUploadMime = (fileName: string, fileType?: string): AudioUploadMime => {
    const normalizedType = (fileType ?? "").toLowerCase().trim()
    if (normalizedType === "audio/mp3") {return "audio/mpeg"}
    if (normalizedType === "audio/x-wav" || normalizedType === "audio/wave") {return "audio/wav"}
    if (normalizedType === "audio/x-m4a") {return "audio/mp4"}
    if (SUPPORTED_AUDIO_MIMES.has(normalizedType as AudioUploadMime)) {
        return normalizedType as AudioUploadMime
    }
    const ext = fileName.toLowerCase().split(".").pop() ?? ""
    switch (ext) {
        case "mp3": return "audio/mpeg"
        case "flac": return "audio/flac"
        case "ogg": return "audio/ogg"
        case "m4a":
        case "mp4": return "audio/mp4"
        case "aac": return "audio/aac"
        case "webm": return "audio/webm"
        default: return "audio/wav"
    }
}

const asChunkedBytes = (bytes: Uint8Array): AsyncIterable<Uint8Array> => ({
    async *[Symbol.asyncIterator]() {
        if (bytes.byteLength === 0) {return}
        for (let offset = 0; offset < bytes.byteLength; offset += UPLOAD_CHUNK_BYTES) {
            yield bytes.subarray(offset, Math.min(bytes.byteLength, offset + UPLOAD_CHUNK_BYTES))
        }
    }
})

export const separateAudioStems = async (input: {
    readonly fileName: string
    readonly mimeType?: AudioUploadMime
    readonly bytes: Uint8Array
    readonly includeInstrumentParts?: boolean
    readonly onProgress?: (progress: ScenarioJobProgress) => void
    readonly signal?: AbortSignal
}): Promise<AudioSeparateResult> => {
    if (input.bytes.byteLength === 0) {
        return {status: "failed", error: "Selected audio file is empty."}
    }

    const guard = await requestNimiRuntime({
        feature: "AI Stem Separator",
        action: "ai",
        slotId: SEPARATE_SLOT_ID
    })
    if (!guard.ok) {
        return {status: "connection-required"}
    }

    const scope = guard.scope
    if (scope.signal.aborted || input.signal?.aborted) {
        return {status: "canceled"}
    }

    const mimeType = input.mimeType ?? inferAudioUploadMime(input.fileName)
    const uploadController = new AbortController()
    const onAbort = () => uploadController.abort()
    const unregisterUploadTask = registerActiveNimiTask(onAbort)
    input.signal?.addEventListener("abort", onAbort, {once: true})
    scope.signal.addEventListener("abort", onAbort, {once: true})

    try {
        const uploaded = await scope.client.ai.artifacts.uploadStream({
            mimeType,
            body: asChunkedBytes(input.bytes),
            signal: uploadController.signal
        })

        if (uploadController.signal.aborted || input.signal?.aborted || scope.signal.aborted) {
            return {status: "canceled"}
        }

        const submitted = await scope.client.ai.scenarioJobs.submit(
            {
                type: "audio-separate",
                mimeType,
                inputs: [{
                    role: "source",
                    mediaKind: "audio",
                    ref: {
                        artifactId: uploaded.artifactId,
                        displayName: input.fileName
                    }
                }],
                includeInstrumentParts: input.includeInstrumentParts ?? true
            },
            {selection: {slotId: SEPARATE_SLOT_ID}}
        )

        const outcome = await awaitScenarioJobCompletion(scope, submitted.job, {
            ...(input.onProgress ? {onProgress: input.onProgress} : {}),
            ...(input.signal ? {signal: input.signal} : {})
        })

        if (outcome.status === "canceled") {
            return {status: "canceled"}
        }
        if (outcome.status === "failed") {
            return {status: "failed", error: outcome.errorMessage ?? "Stem separation failed."}
        }

        const stemSpecs: Array<{ readonly name: string, readonly artifactId: string }> = []
        const seen = new Set<string>()
        const pushStem = (name: string, artifactId?: string): void => {
            if (!artifactId || seen.has(artifactId)) {return}
            seen.add(artifactId)
            stemSpecs.push({name, artifactId})
        }

        const sep = outcome.job.audioSeparation
        if (sep) {
            pushStem("vocals", sep.vocalsArtifactId)
            if (sep.instrumentParts && sep.instrumentParts.length > 0) {
                for (const part of sep.instrumentParts) {
                    pushStem(part.kind.toLowerCase(), part.artifactId)
                }
            }
            pushStem("background", sep.backgroundArtifactId)
        } else {
            outcome.job.artifacts.forEach((artifact, index) => {
                pushStem(`stem-${index + 1}`, artifact.artifactId)
            })
        }

        if (stemSpecs.length === 0) {
            return {status: "failed", error: "Stem separation completed without returning any stem artifacts."}
        }

        const stems: Array<SeparatedAudioStem> = []
        for (const spec of stemSpecs) {
            if (input.signal?.aborted || scope.signal.aborted) {
                return {status: "canceled"}
            }
            const data = await readArtifactBytesFromJob(scope, outcome.job, spec.artifactId)
            stems.push({
                name: spec.name,
                artifactId: spec.artifactId,
                mimeType: data.mimeType,
                bytes: data.bytes
            })
        }

        return {
            status: "completed",
            jobId: outcome.job.jobId,
            stems
        }
    } catch (error) {
        if (uploadController.signal.aborted || input.signal?.aborted || scope.signal.aborted) {
            return {status: "canceled"}
        }
        return {
            status: "failed",
            error: error instanceof Error ? error.message : String(error)
        }
    } finally {
        unregisterUploadTask()
        input.signal?.removeEventListener("abort", onAbort)
        scope.signal.removeEventListener("abort", onAbort)
    }
}
