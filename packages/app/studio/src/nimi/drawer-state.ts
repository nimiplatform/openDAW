import {DefaultObservableValue} from "@opendaw/lib-std"

export type NimiDrawerTab = "producer" | "audio" | "archive"

export namespace NimiDrawerState {
    export const isOpen = new DefaultObservableValue<boolean>(false)
    export const activeTab = new DefaultObservableValue<NimiDrawerTab>("producer")

    export const toggle = (): void => {
        isOpen.setValue(!isOpen.getValue())
    }

    export const open = (tab?: NimiDrawerTab): void => {
        if (tab !== undefined) {
            activeTab.setValue(tab)
        }
        isOpen.setValue(true)
    }

    export const close = (): void => {
        isOpen.setValue(false)
    }
}
