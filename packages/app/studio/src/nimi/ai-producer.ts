import type {NimiLocalAppTextMessage, NimiLocalAppTextTurnEvent} from "@nimiplatform/sdk/app"
import type {NimiUsage} from "@nimiplatform/sdk/contracts"
import {buildProducerSystemPrompt, type ProjectMusicalContext} from "./project-context"
import {registerActiveNimiTask, requestNimiRuntime} from "./session"

export const PRODUCER_SLOT_ID = "producer"

export type ProducerChatMessage = {
    readonly role: "user" | "assistant"
    readonly text: string
}

export type ProducerTurnResult =
    | {
        readonly status: "completed"
        readonly text: string
        readonly finishReason: "stop" | "length" | "tool-calls" | "content-filter"
        readonly usage?: NimiUsage
        readonly traceId: string
    }
    | {
        readonly status: "connection-required"
        readonly message: string
    }
    | {
        readonly status: "canceled"
        readonly partialText: string
    }
    | {
        readonly status: "failed"
        readonly error: string
        readonly partialText: string
    }

const MAX_HISTORY_MESSAGES = 20

export const streamProducerTurn = async (input: {
    readonly prompt: string
    readonly history?: ReadonlyArray<ProducerChatMessage>
    readonly projectContext: ProjectMusicalContext
    readonly onDelta?: (delta: string, accumulated: string) => void
    readonly signal?: AbortSignal
}): Promise<ProducerTurnResult> => {
    const prompt = input.prompt.trim()
    if (!prompt) {
        return {status: "failed", error: "Enter a music production question or idea first.", partialText: ""}
    }

    const guard = await requestNimiRuntime({
        feature: "AI Music Producer",
        action: "ai",
        slotId: PRODUCER_SLOT_ID
    })
    if (!guard.ok) {
        return {status: "connection-required", message: guard.message}
    }

    const scope = guard.scope
    if (scope.signal.aborted || input.signal?.aborted) {
        return {status: "canceled", partialText: ""}
    }

    const messages: Array<NimiLocalAppTextMessage> = [
        {role: "system", text: buildProducerSystemPrompt(input.projectContext)}
    ]
    const historySlice = (input.history ?? []).slice(-MAX_HISTORY_MESSAGES)
    for (const entry of historySlice) {
        if (entry.text.trim().length > 0) {
            messages.push({role: entry.role, text: entry.text})
        }
    }
    messages.push({role: "user", text: prompt})

    let accumulated = ""
    let canceled = false
    let cancelStream: (() => Promise<void>) | null = null

    const abortTurn = (): void => {
        if (canceled) {return}
        canceled = true
        void cancelStream?.().catch(() => undefined)
    }

    const unregisterTask = registerActiveNimiTask(abortTurn)
    const onAbort = (): void => abortTurn()
    input.signal?.addEventListener("abort", onAbort, {once: true})
    scope.signal.addEventListener("abort", onAbort, {once: true})

    try {
        const stream = await scope.client.ai.text.streamTurn({
            selection: {slotId: PRODUCER_SLOT_ID},
            messages
        })
        cancelStream = () => stream.cancel()

        if (canceled || input.signal?.aborted || scope.signal.aborted) {
            await stream.cancel().catch(() => undefined)
            return {status: "canceled", partialText: accumulated}
        }

        for await (const event of stream as AsyncIterable<NimiLocalAppTextTurnEvent>) {
            if (canceled || input.signal?.aborted || scope.signal.aborted) {
                await stream.cancel().catch(() => undefined)
                return {status: "canceled", partialText: accumulated}
            }
            if (event.type === "delta") {
                accumulated += event.text
                input.onDelta?.(event.text, accumulated)
            } else if (event.type === "completed") {
                return {
                    status: "completed",
                    text: accumulated,
                    finishReason: event.finishReason,
                    ...(event.usage ? {usage: event.usage} : {}),
                    traceId: event.traceId
                }
            } else if (event.type === "failed") {
                const detail = event.actionHint
                    ? `${event.reasonCode}: ${event.actionHint}`
                    : event.reasonCode || "AI Producer request failed."
                return {status: "failed", error: detail, partialText: accumulated}
            }
        }

        if (canceled) {
            return {status: "canceled", partialText: accumulated}
        }
        return {
            status: "failed",
            error: "Nimi text stream ended without a terminal event.",
            partialText: accumulated
        }
    } catch (error) {
        if (canceled || input.signal?.aborted || scope.signal.aborted) {
            return {status: "canceled", partialText: accumulated}
        }
        return {
            status: "failed",
            error: error instanceof Error ? error.message : String(error),
            partialText: accumulated
        }
    } finally {
        unregisterTask()
        input.signal?.removeEventListener("abort", onAbort)
        scope.signal.removeEventListener("abort", onAbort)
    }
}
