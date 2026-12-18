import {
    getNimiShell,
    isNimiConnectionRequiredResult,
    NIMI_CONNECTION_REQUIRED_REASON_CODE,
    requireNimiRuntime,
    waitForNimiShell,
    type NimiAppScope,
    type NimiRequireRuntimeAction,
    type NimiRequireRuntimeOptions,
    type NimiRequireRuntimeReason,
    type NimiRequireRuntimeResult,
    type NimiShellElement
} from "@nimiplatform/app-shell"

export type NimiSessionSnapshot = {
    readonly connected: boolean
    readonly sessionId: string | null
    readonly lastEvent: "init" | "connected" | "disconnected" | "revoked" | "switched"
}

export type NimiRuntimeGuardResult =
    | { readonly ok: true, readonly scope: NimiAppScope }
    | {
        readonly ok: false
        readonly connectionRequired: true
        readonly reason: NimiRequireRuntimeReason
        readonly reasonCode: typeof NIMI_CONNECTION_REQUIRED_REASON_CODE
        readonly prompted: boolean
        readonly message: string
    }

type RequireRuntimeFn = (options?: NimiRequireRuntimeOptions) => Promise<NimiRequireRuntimeResult>
type GetShellFn = () => NimiShellElement | null
type WaitForShellFn = () => Promise<NimiShellElement>

let requireRuntimeImpl: RequireRuntimeFn = (options) => requireNimiRuntime(options)
let getShellImpl: GetShellFn = () => getNimiShell()
let waitForShellImpl: WaitForShellFn = () => waitForNimiShell()

const activeTasks = new Set<() => void>()
const sessionListeners = new Set<(snapshot: NimiSessionSnapshot) => void>()
const scopeClearedListeners = new Set<() => void>()

let initialized = false
let boundShell: NimiShellElement | null = null
let unbindShellListeners: (() => void) | null = null
let currentSnapshot: NimiSessionSnapshot = {
    connected: false,
    sessionId: null,
    lastEvent: "init"
}

const notifySession = (next: NimiSessionSnapshot): void => {
    currentSnapshot = next
    for (const listener of [...sessionListeners]) {
        try {
            listener(next)
        } catch (error) {
            console.warn("[NimiSession] listener failed", error)
        }
    }
}

export const abortAllActiveNimiTasks = (): void => {
    const tasks = [...activeTasks]
    activeTasks.clear()
    for (const cancel of tasks) {
        try {
            cancel()
        } catch {
            // Best-effort abort during disconnect/revocation.
        }
    }
}

const clearAuthenticatedState = (): void => {
    abortAllActiveNimiTasks()
    for (const listener of [...scopeClearedListeners]) {
        try {
            listener()
        } catch (error) {
            console.warn("[NimiSession] scope-clear listener failed", error)
        }
    }
}

const readScopeFromShell = (shell: NimiShellElement | null): NimiAppScope | null => {
    if (!shell) {return null}
    const scope = shell.scope
    if (!scope || scope.signal?.aborted) {return null}
    return scope
}

const handleScopeTransition = (
    nextScope: NimiAppScope | null,
    explicitEvent?: "revoked"
): void => {
    const prevSessionId = currentSnapshot.sessionId
    const nextSessionId = nextScope ? (nextScope.viewKey || "connected") : null
    if (explicitEvent === "revoked") {
        clearAuthenticatedState()
        notifySession({connected: false, sessionId: null, lastEvent: "revoked"})
        return
    }
    if (nextScope === null || nextScope.signal?.aborted) {
        if (currentSnapshot.connected || prevSessionId !== null || activeTasks.size > 0) {
            clearAuthenticatedState()
        }
        notifySession({connected: false, sessionId: null, lastEvent: "disconnected"})
        return
    }
    if (prevSessionId !== null && prevSessionId !== nextSessionId) {
        clearAuthenticatedState()
        notifySession({connected: true, sessionId: nextSessionId, lastEvent: "switched"})
        return
    }
    notifySession({connected: true, sessionId: nextSessionId, lastEvent: "connected"})
}

const bindShell = (shell: NimiShellElement): void => {
    if (boundShell === shell) {return}
    unbindShellListeners?.()
    boundShell = shell

    const onScopeChange = (event: Event): void => {
        const detail = (event as CustomEvent<{ scope?: NimiAppScope | null }>).detail
        const scope = detail && "scope" in detail ? (detail.scope ?? null) : readScopeFromShell(shell)
        handleScopeTransition(scope)
    }
    const onRevoked = (): void => {
        handleScopeTransition(null, "revoked")
    }

    shell.addEventListener("nimi:scope-change", onScopeChange)
    shell.addEventListener("nimi:revoked", onRevoked)
    unbindShellListeners = () => {
        shell.removeEventListener("nimi:scope-change", onScopeChange)
        shell.removeEventListener("nimi:revoked", onRevoked)
    }

    // Passive startup sync only: NEVER invokes requireNimiRuntime({ silent: false }).
    handleScopeTransition(readScopeFromShell(shell))
}

/**
 * Passively attaches to `<nimi-shell>` to observe connection state, scope changes,
 * and revocation without ever triggering a login prompt or opening Nimi Center.
 */
export const initNimiSessionController = (): void => {
    if (initialized) {return}
    initialized = true
    const immediate = getShellImpl()
    if (immediate) {
        bindShell(immediate)
        return
    }
    void waitForShellImpl()
        .then(shell => {
            if (initialized) {
                bindShell(shell)
            }
        })
        .catch(() => {
            // Standalone/headless environments without <nimi-shell> stay safely in guest mode.
        })
}

export const getNimiSessionSnapshot = (): NimiSessionSnapshot => currentSnapshot

export const subscribeNimiSession = (listener: (snapshot: NimiSessionSnapshot) => void): (() => void) => {
    sessionListeners.add(listener)
    listener(currentSnapshot)
    return () => {sessionListeners.delete(listener)}
}

export const onNimiScopeCleared = (listener: () => void): (() => void) => {
    scopeClearedListeners.add(listener)
    return () => {scopeClearedListeners.delete(listener)}
}

export const registerActiveNimiTask = (cancel: () => void): (() => void) => {
    activeTasks.add(cancel)
    return () => {activeTasks.delete(cancel)}
}

export const formatConnectionRequiredGuidance = (
    reason: NimiRequireRuntimeReason,
    feature: string,
    slotId?: string
): string => {
    if (reason === "slot-unconfigured" || reason === "slot-blocked") {
        return slotId
            ? `Select a model for the "${slotId}" slot in Nimi Center to use ${feature}.`
            : `Configure an available model in Nimi Center to use ${feature}.`
    }
    if (reason === "revoked") {
        return `Nimi PC authorization was revoked or paused. Reconnect in Nimi Center to use ${feature}.`
    }
    return `Connect your Nimi PC in Nimi Center to use ${feature}.`
}

/**
 * User-initiated runtime guard. Opens Nimi Center contextually when disconnected or
 * when a requested AI slot needs model configuration, and returns a clean non-throwing
 * cancellation object so callers avoid redundant error toasts.
 */
export const requestNimiRuntime = async (options: {
    readonly feature: string
    readonly action: NimiRequireRuntimeAction
    readonly slotId?: string
    readonly silent?: boolean
}): Promise<NimiRuntimeGuardResult> => {
    const result = await requireRuntimeImpl({
        feature: options.feature,
        action: options.action,
        ...(options.slotId ? {slotId: options.slotId} : {}),
        ...(options.silent !== undefined ? {silent: options.silent} : {})
    })
    if (result.ok) {
        handleScopeTransition(result.scope)
        return {ok: true, scope: result.scope}
    }
    const blocked = isNimiConnectionRequiredResult(result) ? result : result
    return {
        ok: false,
        connectionRequired: true,
        reason: blocked.reason,
        reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
        prompted: blocked.prompted,
        message: formatConnectionRequiredGuidance(blocked.reason, options.feature, blocked.slotId ?? options.slotId)
    }
}

export const setNimiRuntimeHooksForTests = (hooks: {
    readonly requireRuntime?: RequireRuntimeFn
    readonly getShell?: GetShellFn
    readonly waitForShell?: WaitForShellFn
}): void => {
    if (hooks.requireRuntime) {requireRuntimeImpl = hooks.requireRuntime}
    if (hooks.getShell) {getShellImpl = hooks.getShell}
    if (hooks.waitForShell) {waitForShellImpl = hooks.waitForShell}
}

export const resetNimiSessionControllerForTests = (): void => {
    unbindShellListeners?.()
    unbindShellListeners = null
    boundShell = null
    initialized = false
    activeTasks.clear()
    sessionListeners.clear()
    scopeClearedListeners.clear()
    currentSnapshot = {connected: false, sessionId: null, lastEvent: "init"}
    requireRuntimeImpl = (options) => requireNimiRuntime(options)
    getShellImpl = () => getNimiShell()
    waitForShellImpl = () => waitForNimiShell()
}
