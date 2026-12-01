import { useCallback, useEffect, useRef, useState } from "react"
import type { editor } from "monaco-editor"

/** The parts of a Monaco model a sync touches. */
export type SyncedModel = Pick<
    editor.ITextModel,
    "getValue" | "getFullModelRange" | "pushStackElement" | "pushEditOperations"
>

/** The parts of a Monaco editor a sync touches. */
export interface SyncedEditor {
    getModel(): SyncedModel | null
}

export interface RetainedModelSync {
    /** Pass as the editor's `onMount`. */
    handleMount: (editor: SyncedEditor) => void
    /** Pass as the editor's `onChange`: it forwards only the user's edits. */
    handleChange: (value: string | undefined) => void
}

/**
 * Keeps a retained Monaco model (`keepCurrentModel`, one per path) in step
 * with its text. `@monaco-editor/react` reuses a retained model as it is when
 * the editor remounts or switches to its path, so a model left alone while
 * the text changed (e.g. the campaign was refetched) would be stale, and the
 * next edit would build on it. On mount and on every path or text change the
 * model is brought to the text when they differ, as an undoable edit that
 * isn't reported as the user's.
 *
 * @param text the text the model should hold: the user's draft when there is
 * one (which the model already holds), else the latest stored text.
 * @param path the model's path, so switching models syncs the new one.
 * @param onEdit called with the text after each edit by the user.
 */
export function useRetainedModelSync(
    text: string,
    path: string,
    onEdit: (value: string) => void,
): RetainedModelSync {
    const editorRef = useRef<SyncedEditor | null>(null)
    const [mounts, setMounts] = useState(0)
    const syncing = useRef(false)

    useEffect(() => {
        const model = editorRef.current?.getModel()
        if (!model || model.getValue() === text) return
        syncing.current = true
        try {
            model.pushStackElement()
            model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null)
            model.pushStackElement()
        } finally {
            syncing.current = false
        }
    }, [text, path, mounts])

    const handleMount = useCallback((editor: SyncedEditor) => {
        editorRef.current = editor
        setMounts((count) => count + 1)
    }, [])

    const handleChange = useCallback(
        (value: string | undefined) => {
            if (!syncing.current) onEdit(value ?? "")
        },
        [onEdit],
    )

    return { handleMount, handleChange }
}
