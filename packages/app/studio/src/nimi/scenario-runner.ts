import type {NimiAppScope} from "@nimiplatform/app-shell"
import type {NimiLocalAppScenarioJob, NimiLocalAppScenarioJobEvent} from "@nimiplatform/sdk/app"
import {registerActiveNimiTask} from "./session"

export const TERMINAL_JOB_STATUSES: ReadonlySet<NimiLocalAppScenarioJob["status"]> = new Set([
    "completed",
    "failed",
    "canceled",
    "timeout"
])

export const isTerminalScenarioJobStatus = (status: NimiLocalAppScenarioJob["status"]): boolean =>
    TERMINAL_JOB_STATUSES.has(status)

export type ScenarioJobProgress = {
    readonly jobId: string
    readonly status: NimiLocalAppScenarioJob["status"]
    readonly progressPercent: number
}

export const awaitScenarioJobCompletion = async (
    scope: NimiAppScope,
    initialJob: NimiLocalAppScenarioJob,
    options: {
        readonly onProgress?: (progress: ScenarioJobProgress) => void
        readonly signal?: AbortSignal
        readonly pollIntervalMs?: number
        readonly maxPolls?: number
    } = {}
): Promise<{
    readonly status: "completed" | "failed" | "canceled"
    readonly job: NimiLocalAppScenarioJob
    readonly errorMessage?: string
}> => {
    let latestJob = initialJob
    options.onProgress?.({
        jobId: latestJob.jobId,
        status: latestJob.status,
        progressPercent: latestJob.progressPercent
    })

    if (isTerminalScenarioJobStatus(latestJob.status)) {
        return toOutcome(latestJob)
    }

    let canceled = false
    let subscriptionCancel: (() => Promise<void>) | null = null
    let remoteCancelSent = false

    const cancelRemoteOnce = (): void => {
        if (remoteCancelSent) {return}
        remoteCancelSent = true
        void scope.client.ai.scenarioJobs.cancel(latestJob.jobId, "user_cancelled").catch(() => undefined)
    }

    const triggerCancel = (): void => {
        if (canceled) {return}
        canceled = true
        void subscriptionCancel?.().catch(() => undefined)
        cancelRemoteOnce()
    }

    const unregisterTask = registerActiveNimiTask(triggerCancel)
    const onExternalAbort = (): void => triggerCancel()
    options.signal?.addEventListener("abort", onExternalAbort, {once: true})
    scope.signal.addEventListener("abort", onExternalAbort, {once: true})

    try {
        if (options.signal?.aborted || scope.signal.aborted) {
            triggerCancel()
            return {status: "canceled", job: {...latestJob, status: "canceled"}}
        }

        // Primary observation: subscribe to live job events.
        if (typeof scope.client.ai.scenarioJobs.subscribe === "function") {
            try {
                const stream = await scope.client.ai.scenarioJobs.subscribe(latestJob.jobId)
                subscriptionCancel = () => stream.cancel()
                if (canceled || options.signal?.aborted || scope.signal.aborted) {
                    await stream.cancel().catch(() => undefined)
                    return {status: "canceled", job: {...latestJob, status: "canceled"}}
                }
                for await (const event of stream as AsyncIterable<NimiLocalAppScenarioJobEvent>) {
                    if (event?.job) {
                        latestJob = event.job
                        options.onProgress?.({
                            jobId: latestJob.jobId,
                            status: latestJob.status,
                            progressPercent: latestJob.progressPercent
                        })
                        if (isTerminalScenarioJobStatus(latestJob.status)) {
                            break
                        }
                    }
                    if (canceled || options.signal?.aborted || scope.signal.aborted) {
                        await stream.cancel().catch(() => undefined)
                        return {status: "canceled", job: {...latestJob, status: "canceled"}}
                    }
                }
            } catch (error) {
                if (canceled || options.signal?.aborted || scope.signal.aborted) {
                    return {status: "canceled", job: {...latestJob, status: "canceled"}}
                }
                // Fall back to explicit polling below if stream drops before terminal state.
                console.warn("[NimiScenarioJob] subscribe interrupted, falling back to get()", error)
            } finally {
                subscriptionCancel = null
            }
        }

        // Fallback polling until terminal status (events are hints per SDK contract).
        const pollIntervalMs = options.pollIntervalMs ?? 800
        const maxPolls = options.maxPolls ?? 300
        let polls = 0
        while (!isTerminalScenarioJobStatus(latestJob.status) && polls < maxPolls) {
            if (canceled || options.signal?.aborted || scope.signal.aborted) {
                return {status: "canceled", job: {...latestJob, status: "canceled"}}
            }
            const observed = await scope.client.ai.scenarioJobs.get(latestJob.jobId)
            latestJob = observed.job
            options.onProgress?.({
                jobId: latestJob.jobId,
                status: latestJob.status,
                progressPercent: latestJob.progressPercent
            })
            if (isTerminalScenarioJobStatus(latestJob.status)) {
                break
            }
            polls += 1
            await sleepAbortable(pollIntervalMs, options.signal, scope.signal)
        }

        if (canceled || options.signal?.aborted || scope.signal.aborted) {
            return {status: "canceled", job: {...latestJob, status: "canceled"}}
        }

        return toOutcome(latestJob)
    } finally {
        unregisterTask()
        options.signal?.removeEventListener("abort", onExternalAbort)
        scope.signal.removeEventListener("abort", onExternalAbort)
    }
}

const toOutcome = (job: NimiLocalAppScenarioJob): {
    readonly status: "completed" | "failed" | "canceled"
    readonly job: NimiLocalAppScenarioJob
    readonly errorMessage?: string
} => {
    if (job.status === "completed") {
        return {status: "completed", job}
    }
    if (job.status === "canceled") {
        return {status: "canceled", job}
    }
    const detail = [job.reasonCode, job.reasonDetail].filter(Boolean).join(": ")
    return {
        status: "failed",
        job,
        errorMessage: detail || `Nimi job ended with status "${job.status}".`
    }
}

const sleepAbortable = (ms: number, signalA?: AbortSignal, signalB?: AbortSignal): Promise<void> =>
    new Promise(resolve => {
        if (signalA?.aborted || signalB?.aborted) {
            resolve()
            return
        }
        const onAbort = () => {
            clearTimeout(timer)
            cleanup()
            resolve()
        }
        const cleanup = () => {
            signalA?.removeEventListener("abort", onAbort)
            signalB?.removeEventListener("abort", onAbort)
        }
        const timer = setTimeout(() => {
            cleanup()
            resolve()
        }, ms)
        signalA?.addEventListener("abort", onAbort, {once: true})
        signalB?.addEventListener("abort", onAbort, {once: true})
    })

export const readArtifactBytesFromJob = async (
    scope: NimiAppScope,
    job: NimiLocalAppScenarioJob,
    artifactId: string
): Promise<{ readonly bytes: Uint8Array, readonly mimeType: string }> => {
    const inline = job.artifacts.find(item => item.artifactId === artifactId)
    if (inline && inline.bytes && inline.bytes.byteLength > 0) {
        return {bytes: inline.bytes, mimeType: inline.mimeType || "audio/wav"}
    }
    const fetched = await scope.client.ai.artifacts.read(artifactId)
    return {bytes: fetched.bytes, mimeType: fetched.mimeType || inline?.mimeType || "audio/wav"}
}
