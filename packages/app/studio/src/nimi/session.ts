import {
    getNimiShell,
    isNimiConnectionRequiredResult,
    isNimiSlotReady,
    NIMI_CONNECTION_REQUIRED_REASON_CODE,
    requireNimiRuntime,
    waitForNimiShell,
    type NimiAppScope,
    type NimiAppSessionSnapshot,
    type NimiRequireRuntimeAction,
    type NimiRequireRuntimeOptions,
    type NimiRequireRuntimeReason,
    type NimiRequireRuntimeResult,
    type NimiScopeChangeReason,
    type NimiShellElement
} from "@nimiplatform/app-shell"

export const NIMI_REVOCATION_REASON_CODES: ReadonlySet<string> = new Set([
    "RUNTIME_CLIENT_SOURCE_PAUSED",
    "RUNTIME_CLIENT_NOT_ADMITTED",
    "SOURCE_NOT_ALLOWED",
    "RUNTIME_CLIENT_CONTEXT_INVALID",
    "PRIMARY_RUNTIME_BINDING_CHANGED",
    "RUNTIME_CLIENT_SOURCE_CHANGED"
])

export const isNimiRevocationReasonCode = (reasonCode: string | null | undefined): boolean =>
    typeof reasonCode === "string" && NIMI_REVOCATION_REASON_CODES.has(reasonCode)

export const isRevocationSnapshot = (snapshot: NimiAppSessionSnapshot | null | undefined): boolean =>
    Boolean(snapshot && (snapshot.pendingRevocation === true || isNimiRevocationReasonCode(snapshot.issue?.reasonCode)))

export const isExplicitSignedOutSnapshot = (snapshot: NimiAppSessionSnapshot | null | undefined): boolean =>
    Boolean(
        snapshot &&
        snapshot.identity.status === "signed-out" &&
        snapshot.runtime.status === "disconnected" &&
        snapshot.runtime.reason === "signed-out"
    )

export const resolveStableViewKey = (input: {
    readonly detailViewKey?: string | null
    readonly snapshot?: NimiAppSessionSnapshot | null
    readonly scope?: NimiAppScope | null
}): string | null =>
    input.detailViewKey ?? input.snapshot?.webView?.viewKey ?? input.scope?.viewKey ?? null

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
    readonly snapshot?: NimiAppSessionSnapshot | null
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
let revocationLatched = false
let observedSignedIn = false
let currentSnapshot: NimiSessionSnapshot = {
    connected: false,
    sessionId: null,
    retained: false,
    lastEvent: "init"
}

const isSameSessionSnapshot = (a: NimiSessionSnapshot, b: NimiSessionSnapshot): boolean =>
    a.connected === b.connected &&
    a.sessionId === b.sessionId &&
    a.retained === b.retained &&
    a.lastEvent === b.lastEvent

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

const readSnapshotFromShell = (shell: NimiShellElement | null): NimiAppSessionSnapshot | null => {
    if (!shell) {return null}
    const candidate = (shell as Partial<NimiShellElement>).snapshot
    if (!candidate || typeof candidate !== "object" || !candidate.identity || !candidate.runtime) {
        return null
    }
    return candidate
}

const isTransientNullScope = (meta: ScopeTransitionMeta): boolean => {
    if (
        meta.explicitRevoked ||
        meta.reason === "signed-out" ||
        meta.reason === "revoked" ||
        meta.reason === "session-changed"
    ) {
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

const enterRevokedState = (): void => {
    const shouldClear =
        !revocationLatched ||
        currentSnapshot.connected ||
        currentSnapshot.sessionId !== null ||
        activeTasks.size > 0
    revocationLatched = true
    if (shouldClear) {
        clearPrivateAccountCaches()
    }
    const next: NimiSessionSnapshot = {
        connected: false,
        sessionId: null,
        retained: false,
        lastEvent: "revoked"
    }
    if (!isSameSessionSnapshot(currentSnapshot, next)) {
        notifySession(next)
    }
}

const handleExplicitSignedOut = (): void => {
    const shouldClear =
        revocationLatched ||
        observedSignedIn ||
        currentSnapshot.connected ||
        currentSnapshot.sessionId !== null ||
        activeTasks.size > 0
    revocationLatched = false
    observedSignedIn = false
    if (shouldClear) {
        clearPrivateAccountCaches()
    }
    const next: NimiSessionSnapshot = {
        connected: false,
        sessionId: null,
        retained: false,
        lastEvent: "disconnected"
    }
    if (!isSameSessionSnapshot(currentSnapshot, next)) {
        notifySession(next)
    }
}

const handleScopeTransition = (
    nextScope: NimiAppScope | null,
    meta: ScopeTransitionMeta = {}
): void => {
    const snapshot = meta.snapshot !== undefined
        ? meta.snapshot
        : readSnapshotFromShell(boundShell ?? getShellImpl())

    if (meta.explicitRevoked || meta.reason === "revoked" || isRevocationSnapshot(snapshot)) {
        if (snapshot?.identity.status === "signed-in") {
            observedSignedIn = true
        } else if (snapshot?.identity.status === "signed-out") {
            observedSignedIn = false
        }
        enterRevokedState()
        return
    }

    if (meta.reason === "signed-out") {
        handleExplicitSignedOut()
        return
    }

    const prevSessionId = currentSnapshot.sessionId
    const liveScope = nextScope && !nextScope.signal?.aborted ? nextScope : null

    if (liveScope === null) {
        if (snapshot?.identity.status === "signed-in") {
            observedSignedIn = true
        } else if (snapshot?.identity.status === "signed-out") {
            observedSignedIn = false
        }
        if (meta.initialSync && !currentSnapshot.connected && prevSessionId === null && !revocationLatched) {
            return
        }
        if (revocationLatched) {
            return
        }
        if (isTransientNullScope(meta)) {
            const retainedViewKey = resolveStableViewKey({
                detailViewKey: meta.viewKey,
                snapshot,
                scope: null
            }) ?? prevSessionId
            // Transient disconnect: ONLY abort in-flight AI tasks; preserve active DAW state and account caches.
            abortAllActiveNimiTasks()
            const next: NimiSessionSnapshot = {
                connected: false,
                sessionId: retainedViewKey,
                retained: true,
                lastEvent: "transient-disconnect"
            }
            if (!isSameSessionSnapshot(currentSnapshot, next)) {
                notifySession(next)
            }
            return
        }
        // Manual disconnect or non-retained session-changed clears private Nimi PC account caches.
        if (currentSnapshot.connected || prevSessionId !== null || activeTasks.size > 0) {
            clearPrivateAccountCaches()
        }
        const next: NimiSessionSnapshot = {
            connected: false,
            sessionId: null,
            retained: false,
            lastEvent: "disconnected"
        }
        if (!isSameSessionSnapshot(currentSnapshot, next)) {
            notifySession(next)
        }
        return
    }

    revocationLatched = false
    observedSignedIn = true
    const nextSessionId = resolveStableViewKey({
        detailViewKey: meta.viewKey,
        snapshot,
        scope: liveScope
    }) ?? "connected"

    if (
        (prevSessionId !== null && prevSessionId !== nextSessionId) ||
        (meta.reason === "session-changed" && prevSessionId !== null)
    ) {
        clearPrivateAccountCaches()
        notifySession({connected: true, sessionId: nextSessionId, retained: false, lastEvent: "switched"})
        return
    }

    if (currentSnapshot.connected && currentSnapshot.sessionId === nextSessionId && !currentSnapshot.retained) {
        return
    }

    notifySession({connected: true, sessionId: nextSessionId, retained: false, lastEvent: "connected"})
}

const handleStateSnapshot = (snapshot: NimiAppSessionSnapshot, initialSync = false): void => {
    // Check pendingRevocation and all 6 @nimiplatform/app-shell@0.27.0 revocation reason codes FIRST.
    if (isRevocationSnapshot(snapshot)) {
        if (snapshot.identity.status === "signed-in") {
            observedSignedIn = true
        } else if (snapshot.identity.status === "signed-out") {
            observedSignedIn = false
        }
        enterRevokedState()
        return
    }

    // Explicit signed-out clears revocation latch and private account state even when nimi:scope-change did not fire.
    if (isExplicitSignedOutSnapshot(snapshot)) {
        handleExplicitSignedOut()
        return
    }

    const candidateScope = snapshot.runtime.status === "connected"
        ? snapshot.runtime.scope
        : snapshot.webView?.scope ?? null
    const liveScope = candidateScope && !candidateScope.signal?.aborted ? candidateScope : null

    if (revocationLatched) {
        if (liveScope !== null && snapshot.identity.status === "signed-in") {
            handleScopeTransition(liveScope, {
                viewKey: resolveStableViewKey({snapshot, scope: liveScope}),
                retained: false,
                reason: "connected",
                snapshot,
                initialSync
            })
        }
        return
    }

    if (snapshot.identity.status === "signed-out") {
        const hadSignedInState =
            observedSignedIn ||
            currentSnapshot.connected ||
            currentSnapshot.sessionId !== null ||
            activeTasks.size > 0
        observedSignedIn = false
        if (!hadSignedInState) {
            return
        }
        clearPrivateAccountCaches()
        const next: NimiSessionSnapshot = {
            connected: false,
            sessionId: null,
            retained: false,
            lastEvent: "disconnected"
        }
        if (!isSameSessionSnapshot(currentSnapshot, next)) {
            notifySession(next)
        }
        return
    }

    if (snapshot.identity.status !== "signed-in") {
        if (
            snapshot.identity.status === "unavailable" &&
            (observedSignedIn || currentSnapshot.connected || currentSnapshot.sessionId !== null || activeTasks.size > 0)
        ) {
            observedSignedIn = false
            clearPrivateAccountCaches()
            const next: NimiSessionSnapshot = {
                connected: false,
                sessionId: null,
                retained: false,
                lastEvent: "disconnected"
            }
            if (!isSameSessionSnapshot(currentSnapshot, next)) {
                notifySession(next)
            }
        }
        return
    }

    observedSignedIn = true
    if (liveScope !== null) {
        handleScopeTransition(liveScope, {
            viewKey: resolveStableViewKey({snapshot, scope: liveScope}),
            retained: false,
            reason: "connected",
            snapshot,
            initialSync
        })
        return
    }

    if (snapshot.runtime.status === "disconnected" && snapshot.runtime.reason === "manual-disconnect") {
        handleScopeTransition(null, {
            viewKey: null,
            retained: false,
            reason: "manual-disconnect",
            snapshot,
            initialSync
        })
        return
    }

    if (snapshot.webView !== null) {
        handleScopeTransition(null, {
            viewKey: resolveStableViewKey({snapshot, scope: null}),
            retained: true,
            reason: "transient-disconnect",
            snapshot,
            initialSync
        })
        return
    }

    if (snapshot.runtime.status === "unavailable") {
        handleScopeTransition(null, {
            viewKey: null,
            retained: false,
            reason: "session-changed",
            snapshot,
            initialSync
        })
    }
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
        const snapshot = readSnapshotFromShell(shell)
        const scope = detail && "scope" in detail ? (detail.scope ?? null) : readScopeFromShell(shell)
        handleScopeTransition(scope, {
            ...(detail && "viewKey" in detail ? {viewKey: detail.viewKey ?? null} : {}),
            ...(detail && typeof detail.retained === "boolean" ? {retained: detail.retained} : {}),
            ...(detail?.reason ? {reason: detail.reason} : {}),
            snapshot
        })
    }
    const onStateChange = (event: Event): void => {
        const detail = (event as CustomEvent<{
            readonly snapshot?: NimiAppSessionSnapshot | null
        }>).detail
        const snapshot = detail?.snapshot ?? readSnapshotFromShell(shell)
        if (!snapshot) {return}
        handleStateSnapshot(snapshot)
    }
    const onRevoked = (): void => {
        handleScopeTransition(null, {
            retained: false,
            reason: "revoked",
            explicitRevoked: true,
            snapshot: readSnapshotFromShell(shell)
        })
    }

    shell.addEventListener("nimi:scope-change", onScopeChange)
    shell.addEventListener("nimi:state-change", onStateChange)
    shell.addEventListener("nimi:revoked", onRevoked)
    unbindShellListeners = () => {
        shell.removeEventListener("nimi:scope-change", onScopeChange)
        shell.removeEventListener("nimi:state-change", onStateChange)
        shell.removeEventListener("nimi:revoked", onRevoked)
    }

    // Passive startup sync only: NEVER invokes requireNimiRuntime({ silent: false }).
    const initialSnapshot = readSnapshotFromShell(shell)
    if (initialSnapshot) {
        handleStateSnapshot(initialSnapshot, true)
    } else {
        const initialScope = readScopeFromShell(shell)
        handleScopeTransition(initialScope, {
            ...(initialScope ? {viewKey: resolveStableViewKey({scope: initialScope}), reason: "connected"} : {}),
            initialSync: true
        })
    }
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
        const snapshot = readSnapshotFromShell(boundShell ?? getShellImpl())
        handleScopeTransition(result.scope, {
            viewKey: resolveStableViewKey({snapshot, scope: result.scope}),
            retained: false,
            reason: "connected",
            snapshot
        })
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
    revocationLatched = false
    observedSignedIn = false
    activeTasks.clear()
    sessionListeners.clear()
    scopeClearedListeners.clear()
    currentSnapshot = {connected: false, sessionId: null, retained: false, lastEvent: "init"}
    requireRuntimeImpl = (options) => requireNimiRuntime(options)
    getShellImpl = () => getNimiShell()
    waitForShellImpl = () => waitForNimiShell()
}
