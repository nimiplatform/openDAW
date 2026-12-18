import type {NimiLocalAppMusicGenerateSpec, NimiLocalAppMusicGeneration} from "@nimiplatform/sdk/app"
import {awaitScenarioJobCompletion, readArtifactBytesFromJob, type ScenarioJobProgress} from "./scenario-runner"
import {requestNimiRuntime} from "./session"

export const COMPOSE_SLOT_ID = "compose"

export type MusicGenerateResult =
    | {
        readonly status: "completed"
        readonly jobId: string
        readonly artifactId: string
        readonly mimeType: string
        readonly bytes: Uint8Array
        readonly audioInfo?: NimiLocalAppMusicGeneration["audioInfo"]
    }
    | {
        readonly status: "connection-required"
        readonly message: string
    }
    | {
        readonly status: "canceled"
    }
    | {
        readonly status: "failed"
        readonly error: string
    }

export const generateMusicLoop = async (input: {
    readonly prompt: string
    readonly lyrics?: string
    readonly durationSeconds?: number
    readonly instrumental?: boolean
    readonly onProgress?: (progress: ScenarioJobProgress) => void
    readonly signal?: AbortSignal
}): Promise<MusicGenerateResult> => {
    const prompt = input.prompt.trim()
    if (!prompt) {
        return {status: "failed", error: "Describe the loop or backing track style before generating."}
    }

    const guard = await requestNimiRuntime({
        feature: "AI Loop & Backing Track Generator",
        action: "ai",
        slotId: COMPOSE_SLOT_ID
    })
    if (!guard.ok) {
        return {status: "connection-required", message: guard.message}
    }

    const scope = guard.scope
    if (scope.signal.aborted || input.signal?.aborted) {
        return {status: "canceled"}
    }

    const instrumental = input.instrumental ?? true
    const spec: NimiLocalAppMusicGenerateSpec = {
        type: "music-generate",
        prompt,
        lyrics: instrumental ? "" : (input.lyrics ?? "").trim(),
        instrumental,
        ...(typeof input.durationSeconds === "number" && Number.isFinite(input.durationSeconds)
            ? {durationSeconds: Math.max(4, Math.min(120, Math.round(input.durationSeconds)))}
            : {})
    }

    try {
        const submitted = await scope.client.ai.scenarioJobs.submit(spec, {
            selection: {slotId: COMPOSE_SLOT_ID}
        })
        const outcome = await awaitScenarioJobCompletion(scope, submitted.job, {
            ...(input.onProgress ? {onProgress: input.onProgress} : {}),
            ...(input.signal ? {signal: input.signal} : {})
        })

        if (outcome.status === "canceled") {
            return {status: "canceled"}
        }
        if (outcome.status === "failed") {
            return {status: "failed", error: outcome.errorMessage ?? "Music generation failed."}
        }

        const mixArtifactId = outcome.job.musicGeneration?.mixArtifactId
            ?? outcome.job.artifacts[0]?.artifactId
        if (!mixArtifactId) {
            return {status: "failed", error: "Music generation completed without an audio artifact."}
        }

        const artifact = await readArtifactBytesFromJob(scope, outcome.job, mixArtifactId)
        return {
            status: "completed",
            jobId: outcome.job.jobId,
            artifactId: mixArtifactId,
            mimeType: artifact.mimeType,
            bytes: artifact.bytes,
            ...(outcome.job.musicGeneration?.audioInfo
                ? {audioInfo: outcome.job.musicGeneration.audioInfo}
                : {})
        }
    } catch (error) {
        if (input.signal?.aborted || scope.signal.aborted) {
            return {status: "canceled"}
        }
        return {
            status: "failed",
            error: error instanceof Error ? error.message : String(error)
        }
    }
}
