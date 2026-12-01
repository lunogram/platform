import { act, renderHook } from "@testing-library/react"
import type { IRange, Range } from "monaco-editor"
import { describe, expect, it, vi } from "vitest"
import { useRetainedModelSync, type SyncedEditor, type SyncedModel } from "./useRetainedModelSync"

/**
 * A model that reports content changes synchronously, as Monaco does, and
 * records undo stops: enough to see what a sync did.
 */
function fakeModel(initial: string, onContentChange: (value: string) => void) {
    let value = initial
    const history: string[] = []
    const model: SyncedModel = {
        getValue: () => value,
        // Monaco's Range class; the sync only passes it back to the model.
        getFullModelRange: () =>
            ({
                startLineNumber: 1,
                startColumn: 1,
                endLineNumber: 1,
                endColumn: 1,
            }) as IRange as Range,
        pushStackElement: () => {
            history.push(value)
        },
        pushEditOperations: (_before, operations) => {
            value = operations[0].text ?? ""
            onContentChange(value)
            return null
        },
    }
    return { model, history }
}

function render(text: string, path: string, retained: string) {
    const onEdit = vi.fn()
    // The library calls onChange from the model's change event.
    let handleChange: (value: string | undefined) => void = () => {}
    const { model, history } = fakeModel(retained, (value) => handleChange(value))
    const editor: SyncedEditor = { getModel: () => model }
    const hook = renderHook(({ text, path }) => useRetainedModelSync(text, path, onEdit), {
        initialProps: { text, path },
    })
    handleChange = (value) => hook.result.current.handleChange(value)
    return { ...hook, model, history, editor, onEdit }
}

describe("useRetainedModelSync", () => {
    it("brings a stale retained model up to date on mount, undoably and without reporting an edit", () => {
        const { result, model, history, editor, onEdit } = render("new", "a.json", "old")

        act(() => result.current.handleMount(editor))

        expect(model.getValue()).toBe("new")
        expect(history).toEqual(["old", "new"])
        expect(onEdit).not.toHaveBeenCalled()
    })

    it("leaves a model that already holds the text alone", () => {
        const { result, history, editor } = render("same", "a.json", "same")

        act(() => result.current.handleMount(editor))

        expect(history).toEqual([])
    })

    it("syncs again when the path switches to another retained model", () => {
        const { result, rerender, model, editor } = render("en", "en.json", "en")
        act(() => result.current.handleMount(editor))

        // The editor now shows the nl model, retained with older text.
        const nl = fakeModel("nl old", (value) => result.current.handleChange(value))
        editor.getModel = () => nl.model
        rerender({ text: "nl new", path: "nl.json" })

        expect(nl.model.getValue()).toBe("nl new")
        expect(model.getValue()).toBe("en")
    })

    it("forwards the user's edits", () => {
        const { result, onEdit } = render("a", "a.json", "a")

        act(() => result.current.handleChange("ab"))
        act(() => result.current.handleChange(undefined))

        expect(onEdit.mock.calls).toEqual([["ab"], [""]])
    })
})
