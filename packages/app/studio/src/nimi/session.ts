import {
    getNimiShell,
    isNimiConnectionRequiredResult,
    isNimiSlotReady,
    NIMI_CONNECTION_REQUIRED_REASON_CODE,
    requireNimiRuntime,
    waitForNimiShell,
    type NimiAppScope,
    type NimiRequireRuntimeAction,
    type NimiRequireRuntimeOptions,
    type NimiRequireRuntimeReason,
    type NimiRequireRuntimeResult,
    type NimiScopeChangeReason,
    type NimiShellElement
} from "@nimiplatform/app-shell"

export type NimiSessionSnapshot = {
    readonly connected: boolean
    readonly sessionId: string | null
    readonly retained: boolean
    readonly lastEvent: "init" | "connected" | "transient-disconnect" | "disconnected" | "revoked" | "switched"
}

export type NimiRuntimeGuardResult =
    | { readonly ok: true, readonly scope: NimiAppScope }
    | {
        readonly ok: false
        readonly connectionRequired: true
        readonly reason: NimiRequireRuntimeReason
        readonly reasonCode: typeof NIMI_CONNECTION_REQUIRED_REASON_CODE
        readonly prompted: boolean
        readonly slotId?: string
    }

type RequireRuntimeFn = (options?: NimiRequireRuntimeOptions) => Promise<NimiRequireRuntimeResult>
type GetShellFn = () => NimiShellElement | null
type WaitForShellFn = () => Promise<NimiShellElement>

type ScopeTransitionMeta = {
    readonly viewKey?: string | null
    readonly retained?: boolean
    readonly reason?: NimiScopeChangeReason
    readonly explicitRevoked?: boolean
    readonly initialSync?: boolean
}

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
    retained: false,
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

const clearPrivateAccountCaches = (): void => {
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

const isTransientNullScope = (meta: ScopeTransitionMeta): boolean => {
    if (meta.explicitRevoked || meta.reason === "signed-out" || meta.reason === "revoked") {
        return false
    }
    if (meta.retained === true || meta.reason === "transient-disconnect") {
        return true
    }
    if (meta.retained === false || meta.reason === "manual-disconnect") {
        return false
    }
    // Conservative default when detail omits retained/reason: treat as transient so user work is never wiped.
    return true
}

const handleScopeTransition = (
    nextScope: NimiAppScope | null,
    meta: ScopeTransitionMeta = {}
): void => {
    const prevSessionId = currentSnapshot.sessionId
    const nextSessionId = nextScope ? (nextScope.viewKey || meta.viewKey || "connected") : null

    if (meta.explicitRevoked || meta.reason === "revoked") {
        clearPrivateAccountCaches()
        notifySession({connected: false, sessionId: null, retained: false, lastEvent: "revoked"})
        return
    }

    if (nextScope === null || nextScope.signal?.aborted) {
        if (meta.initialSync && !currentSnapshot.connected && prevSessionId === null) {
            return
        }
        if (isTransientNullScope(meta)) {
            // Transient disconnect: ONLY abort in-flight AI tasks; preserve active DAW state and account caches.
            abortAllActiveNimiTasks()
            notifySession({
                connected: false,
                sessionId: meta.viewKey ?? prevSessionId,
                retained: true,
                lastEvent: "transient-disconnect"
            })
            return
        }
        // Explicit sign-out / manual disconnect with retained: false clears private Nimi PC account caches.
        if (currentSnapshot.connected || prevSessionId !== null || activeTasks.size > 0) {
            clearPrivateAccountCaches()
        }
        notifySession({connected: false, sessionId: null, retained: false, lastEvent: "disconnected"})
        return
    }

    if (
        (prevSessionId !== null && prevSessionId !== nextSessionId) ||
        (meta.reason === "session-changed" && prevSessionId !== null)
    ) {
        clearPrivateAccountCaches()
        notifySession({connected: true, sessionId: nextSessionId, retained: false, lastEvent: "switched"})
        return
    }

    notifySession({connected: true, sessionId: nextSessionId, retained: false, lastEvent: "connected"})
}

const bindShell = (shell: NimiShellElement): void => {
    if (boundShell === shell) {return}
    unbindShellListeners?.()
    boundShell = shell

    const onScopeChange = (event: Event): void => {
        const detail = (event as CustomEvent<{
            readonly scope?: NimiAppScope | null
            readonly viewKey?: string | null
            readonly retained?: boolean
            readonly reason?: NimiScopeChangeReason
        }>).detail
        const scope = detail && "scope" in detail ? (detail.scope ?? null) : readScopeFromShell(shell)
        handleScopeTransition(scope, {
            ...(detail && "viewKey" in detail ? {viewKey: detail.viewKey ?? null} : {}),
            ...(detail && typeof detail.retained === "boolean" ? {retained: detail.retained} : {}),
            ...(detail?.reason ? {reason: detail.reason} : {})
        })
    }
    const onRevoked = (): void => {
        handleScopeTransition(null, {retained: false, reason: "revoked", explicitRevoked: true})
    }

    shell.addEventListener("nimi:scope-change", onScopeChange)
    shell.addEventListener("nimi:revoked", onRevoked)
    unbindShellListeners = () => {
        shell.removeEventListener("nimi:scope-change", onScopeChange)
        shell.removeEventListener("nimi:revoked", onRevoked)
    }

    // Passive startup sync only: NEVER invokes requireNimiRuntime({ silent: false }).
    const initialScope = readScopeFromShell(shell)
    handleScopeTransition(initialScope, {
        ...(initialScope ? {viewKey: initialScope.viewKey, reason: "connected"} : {}),
        initialSync: true
    })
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

export const isNimiAiSlotReady = (slotId: string): boolean => {
    const shell = getShellImpl()
    if (!shell || typeof shell.getSlotState !== "function") {return false}
    return isNimiSlotReady(shell.getSlotState(slotId))
}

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

/**
 * User-initiated runtime guard. Opens Nimi Center contextually when disconnected or
 * when a requested AI slot needs model configuration, and returns a clean non-throwing
 * cancellation object so callers return silently without redundant error toasts.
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
        handleScopeTransition(result.scope, {viewKey: result.scope.viewKey, retained: false, reason: "connected"})
        return {ok: true, scope: result.scope}
    }
    if (isNimiConnectionRequiredResult(result)) {
        return {
            ok: false,
            connectionRequired: true,
            reason: result.reason,
            reasonCode: result.reasonCode,
            prompted: result.prompted,
            ...(result.slotId ? {slotId: result.slotId} : {})
        }
    }
    return {
        ok: false,
        connectionRequired: true,
        reason: "unavailable",
        reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
        prompted: false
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
    currentSnapshot = {connected: false, sessionId: null, retained: false, lastEvent: "init"}
    requireRuntimeImpl = (options) => requireNimiRuntime(options)
    getShellImpl = () => getNimiShell()
    waitForShellImpl = () => waitForNimiShell()
}
