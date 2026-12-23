// @vitest-environment jsdom

import {beforeEach, describe, expect, it, vi} from "vitest"
import {DefaultObservableValue, EmptyExec, Nullable, Option, Provider} from "@opendaw/lib-std"
import type {ProjectProfileService} from "@/service/ProjectProfileService"
import type {StudioService} from "@/service/StudioService"
import type {Workspace} from "@/ui/workspace/Workspace"

vi.mock("@opendaw/lib-dom", async importOriginal => {
    const original = await importOriginal<typeof import("@opendaw/lib-dom")>()
    return {...original, Html: {...original.Html, adoptStyleSheet: (_css: string, prefix = "C") => prefix}}
})
vi.mock("@/ui/surface/Surface", () => ({Surface: {getById: () => Option.None}}))
vi.mock("@/ui/components/dialogs", () => ({Dialogs: {}}))
vi.mock("@/ui/components/Icon", () => ({Icon: EmptyExec}))
vi.mock("@opendaw/studio-core", () => ({ContextMenu: {subscribe: () => ({terminate: EmptyExec})}}))
vi.mock("@/service/SampleEditorService", () => ({SampleEditorRoute: "/sample-editor"}))
vi.mock("@/ui/header/Header", () => ({Header: () => document.createElement("header")}))
vi.mock("@/ui/Footer", () => ({Footer: () => document.createElement("footer")}))
vi.mock("@/ui/RoomStatus", () => ({RoomStatus: EmptyExec}))
vi.mock("@/ui/ChatOverlay", () => ({ChatOverlay: EmptyExec}))
vi.mock("@/nimi/NimiStudioDrawer", () => ({NimiStudioDrawer: EmptyExec}))

describe("studio workspace routes", () => {
    beforeEach(() => {
        vi.resetModules()
        for (const file of Object.keys(import.meta.glob("./pages/**/*Page.tsx"))) {
            const component = file.substring(file.lastIndexOf("/") + 1, file.length - 4)
            vi.doMock(file, () => ({[component]: EmptyExec}))
        }
    })
    it.each(["/", "/index.html"])("reuses the workspace and confirms Back from a project opened at %s", async path => {
        history.replaceState(null, "", path)
        const {RouteLocation} = await import("@opendaw/lib-jsx")
        const {StudioNavigation} = await import("@/service/StudioNavigation")
        const {PanelContents} = await import("@/ui/workspace/PanelContents")
        const workspace = vi.spyOn(await import("@/ui/workspace/WorkspacePage"), "WorkspacePage")
        const {App} = await import("@/ui/App")
        const screen = new DefaultObservableValue<Nullable<Workspace.ScreenKeys>>("dashboard")
        const profile = new DefaultObservableValue<Option<unknown>>(Option.None)
        const Profiles = vi.fn<Provider<ProjectProfileService>>()
        const approve = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
        const navigation = new StudioNavigation(screen, Object.assign(new Profiles(), {
            getValue: () => profile.getValue(),
            setValue: (value: Option<unknown>) => profile.setValue(value),
            approveLosingChanges: approve
        }))
        profile.subscribe(owner => owner.getValue().nonEmpty() ? navigation.onProjectOpened() : navigation.onProjectClosed())
        const Service = vi.fn<Provider<StudioService>>()
        App(Object.assign(new Service(), {
            layout: {screen},
            panelLayout: new PanelContents({create: () => document.createElement("section")}),
            roomAwareness: new DefaultObservableValue(null)
        }))
        await Promise.resolve()
        profile.setValue(Option.wrap({}))
        await Promise.resolve()
        expect(RouteLocation.get().path).toBe("/create")
        expect(screen.getValue()).toBe("default")
        expect(workspace).toHaveBeenCalledOnce()
        history.back()
        await vi.waitFor(() => expect(approve).toHaveBeenCalledOnce())
        expect(RouteLocation.get().path).toBe("/create")
        expect(profile.getValue().nonEmpty()).toBe(true)
        history.back()
        await vi.waitFor(() => expect(approve).toHaveBeenCalledTimes(2))
        expect(RouteLocation.get().path).toBe(path)
        expect(profile.getValue().isEmpty()).toBe(true)
        expect(screen.getValue()).toBe("dashboard")
        expect(workspace).toHaveBeenCalledOnce()
    })
})
