import { useContext, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Editor, useMonaco } from "@monaco-editor/react"
import type { editor } from "monaco-editor"
import {
    ChevronDown,
    ChevronUp,
    AlertCircle,
    AlertTriangle,
    Braces,
    Cog,
    Languages,
    Undo2,
} from "lucide-react"

import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { CampaignContext, TemplateContext } from "@/contexts"
import { sameLocale } from "@/lib/messages"
import { cn } from "@/utils"
import type { User } from "@/types"
import { UserSelection } from "../../../UserSelection"
import type { UseCampaignMessagesResult } from "../hooks/useCampaignMessages"
import { TabButton } from "./TabButton"
import { useRetainedModelSync } from "./useRetainedModelSync"

type DataTab = "props" | "messages"

const JSON_EDITOR_OPTIONS: editor.IStandaloneEditorConstructionOptions = {
    automaticLayout: true,
    minimap: { enabled: false },
    fontSize: 12,
    lineHeight: 18,
    scrollBeyondLastLine: false,
    padding: { top: 8, bottom: 8 },
    renderLineHighlight: "line",
    smoothScrolling: true,
    cursorBlinking: "smooth",
    cursorSmoothCaretAnimation: "on",
    guides: { indentation: false },
    stickyScroll: { enabled: false },
    tabSize: 2,
    wordWrap: "on",
    folding: true,
    lineNumbers: "on",
    lineNumbersMinChars: 3,
    glyphMargin: false,
    formatOnPaste: true,
    formatOnType: true,
}

/** Tabs keep their usual size from a 28rem wide pane up, and tighten below it. */
const COMPACT_TAB = "gap-1.5 px-2.5 @md:gap-2 @md:px-4"

interface PropsEditorPanelProps {
    /** Current JSON string displayed in the editor */
    value: string
    /** Called with new JSON string whenever the user edits (every keystroke) */
    onChange: (value: string) => void
    /** Reset the editor content to the default props */
    onReset: () => void
    /** Whether the user has modified the props from the defaults */
    isCustomized: boolean
    /** Validation error message when JSON is invalid, null when valid */
    validationError: string | null
    /** Property paths in the edited props that are not part of the variable schema */
    extraProps: string[]
    /** Project ID for user search */
    projectId: string
    /** Currently selected user */
    selectedUser: User | null
    /** Called when a user is selected from the dropdown */
    onUserSelect: (user: User) => void
    /** The campaign's messages and the preview locale */
    messages: UseCampaignMessagesResult
}

export function PropsEditorPanel({
    value,
    onChange,
    onReset,
    isCustomized,
    validationError,
    extraProps,
    projectId,
    selectedUser,
    onUserSelect,
    messages,
}: PropsEditorPanelProps) {
    const { t } = useTranslation()
    const [collapsed, setCollapsed] = useState(false)
    const [tab, setTab] = useState<DataTab>("props")
    const messagesModelDir = useMessagesModelDir()
    const messagesModelPath = `${messagesModelDir}${messages.messagesLocale}.json`
    const messagesModel = useRetainedModelSync(
        messages.messagesJson,
        messagesModelPath,
        messages.handleMessagesJsonChange,
    )

    const selectTab = (next: DataTab) => {
        // Clicking the open tab folds the panel, like the header used to.
        setCollapsed(next === tab ? !collapsed : false)
        setTab(next)
    }

    const error = tab === "props" ? validationError : messages.messagesError

    return (
        <div className={cn("flex flex-col border-t bg-background", collapsed ? "h-auto" : "h-70")}>
            {/* Header bar. In a narrow pane (under 28rem) the tabs tighten up, and
                the pickers move to a second row once less than 12rem is left
                beside the tabs, so both stay reachable. */}
            <div className="@container flex flex-wrap items-center border-b bg-background px-1">
                <div className="flex items-center shrink-0">
                    <TabButton
                        active={tab === "props"}
                        onClick={() => selectTab("props")}
                        icon={<Braces className="h-4 w-4" />}
                        label="props.json"
                        className={COMPACT_TAB}
                    />
                    <TabButton
                        active={tab === "messages"}
                        onClick={() => selectTab("messages")}
                        icon={<Languages className="h-4 w-4" />}
                        label="messages.json"
                        className={COMPACT_TAB}
                    />
                    <button
                        onClick={() => setCollapsed((c) => !c)}
                        aria-label={
                            collapsed
                                ? t("campaign.template.email.editor.expand", "Expand")
                                : t("campaign.template.email.editor.collapse", "Collapse")
                        }
                        className="p-2 text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                        {collapsed ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                        )}
                    </button>
                </div>

                <div className="flex grow basis-0 min-w-48 items-center justify-end gap-2 pr-2 py-1">
                    {!collapsed && error && (
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <div className="flex items-center gap-1.5 text-destructive shrink-0">
                                    <AlertCircle className="h-3.5 w-3.5" />
                                    <span className="text-xs">
                                        {t(
                                            "campaign.template.email.editor.invalidJson",
                                            "Invalid JSON",
                                        )}
                                    </span>
                                </div>
                            </TooltipTrigger>
                            <TooltipContent side="top" className="max-w-xs">
                                {error}
                            </TooltipContent>
                        </Tooltip>
                    )}
                    <PreviewLocaleSelect messages={messages} />
                    <UserSelection
                        projectId={projectId}
                        value={selectedUser}
                        onChange={onUserSelect}
                        size="sm"
                    />
                </div>
            </div>

            {/* Collapsible editor content */}
            {!collapsed && tab === "props" && (
                <div className="flex-1 min-h-0 relative">
                    {/* Warning banner for extra (non-schema) properties */}
                    {extraProps.length > 0 && (
                        <div className="flex items-start gap-2 px-3 py-2 bg-yellow-50 dark:bg-yellow-950/30 border-b border-yellow-200 dark:border-yellow-800 text-yellow-800 dark:text-yellow-200 text-xs">
                            <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                            <span>
                                {t(
                                    "campaign.template.email.editor.unknownProps",
                                    "Unknown properties: ",
                                )}
                                <span className="font-mono">{extraProps.join(", ")}</span>
                            </span>
                        </div>
                    )}

                    <Editor
                        key="props"
                        path="file:///props.json"
                        value={value}
                        defaultLanguage="json"
                        onChange={(val) => onChange(val ?? "")}
                        options={JSON_EDITOR_OPTIONS}
                    />

                    {/* Bottom-right status indicator — matches PlainTextEditor pattern */}
                    <div className="absolute bottom-3 right-3 z-10">
                        {isCustomized ? (
                            <button
                                onClick={onReset}
                                className={cn(
                                    "flex items-center gap-1.5 px-2.5 py-1.5 rounded-md",
                                    "bg-primary text-primary-foreground shadow-sm",
                                    "text-xs",
                                    "hover:bg-primary/90",
                                    "transition-colors cursor-pointer",
                                )}
                            >
                                <Undo2 className="h-3 w-3" />
                                <span className="font-medium">
                                    {t(
                                        "campaign.template.email.editor.revertToDefaults",
                                        "Revert to defaults",
                                    )}
                                </span>
                            </button>
                        ) : (
                            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-muted/90 backdrop-blur-sm">
                                <Cog className="h-3 w-3 text-muted-foreground" />
                                <span className="text-xs text-muted-foreground font-medium">
                                    {t("campaign.template.email.editor.defaultProps", "Default")}
                                </span>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {!collapsed && tab === "messages" && (
                <div className="flex-1 min-h-0 flex flex-col">
                    <MessagesBanner messages={messages} />
                    <div className="flex-1 min-h-0">
                        {/* The session owns the locale models (see useMessagesModelDir):
                            keep them when the tab is switched or the panel folds, so
                            each locale's undo history survives; useRetainedModelSync
                            brings a kept model up to date when it is shown again. */}
                        <Editor
                            key="messages"
                            path={messagesModelPath}
                            value={messages.messagesJson}
                            defaultLanguage="json"
                            keepCurrentModel
                            onMount={messagesModel.handleMount}
                            onChange={messagesModel.handleChange}
                            options={JSON_EDITOR_OPTIONS}
                        />
                    </div>
                </div>
            )}
        </div>
    )
}

/**
 * @returns the directory URI of this editor session's messages.json models,
 * one per locale. Monaco keeps models globally by URI, so the directory is
 * unique to the campaign, template and session. The models live as long as
 * the session, across tab switches and folding, and are disposed when it ends.
 */
function useMessagesModelDir(): string {
    const [campaign] = useContext(CampaignContext)
    const [template] = useContext(TemplateContext)
    const [session] = useState(() => crypto.randomUUID())
    const dir = `/campaigns/${campaign.id}/templates/${template.id}/${session}/messages/`
    const monaco = useMonaco()

    useEffect(() => {
        if (!monaco) return
        return () => {
            for (const model of monaco.editor.getModels()) {
                if (model.uri.path.startsWith(dir)) model.dispose()
            }
        }
    }, [monaco, dir])

    return `file://${dir}`
}

/** Picks the locale the preview resolves messages for. */
function PreviewLocaleSelect({ messages }: { messages: UseCampaignMessagesResult }) {
    const { t } = useTranslation()
    const { projectLocales, previewLocale, setPreviewLocale } = messages
    if (projectLocales.length === 0) return null

    // The preview user's locale may not be a project locale; still show it.
    const known = projectLocales.some((l) => sameLocale(l.key, previewLocale))
    const label = t("campaign.template.email.editor.messages.previewLocale", "Preview locale")

    return (
        <Select value={previewLocale} onValueChange={setPreviewLocale}>
            <SelectTrigger
                aria-label={label}
                title={label}
                className="h-8 w-auto gap-1.5 px-2.5 text-xs shrink-0"
            >
                <Languages className="h-3.5 w-3.5 opacity-60" />
                <SelectValue>{previewLocale}</SelectValue>
            </SelectTrigger>
            <SelectContent>
                {!known && previewLocale && (
                    <SelectItem value={previewLocale} className="text-xs">
                        {previewLocale}
                    </SelectItem>
                )}
                {projectLocales.map((locale) => (
                    <SelectItem key={locale.key} value={locale.key} className="text-xs">
                        {locale.label}
                        <span className="ml-1.5 font-mono text-muted-foreground">{locale.key}</span>
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    )
}

/** Lists what's wrong with the shown locale's messages, in the style of the unknown-props warning. */
function MessagesBanner({ messages }: { messages: UseCampaignMessagesResult }) {
    const { t } = useTranslation()
    const { messagesError: error, issues, messagesLocale, previewLocale } = messages

    const rows: Array<{ label: string; items: string[] }> = [
        {
            label: t(
                "campaign.template.email.editor.messages.editingFallback",
                "The preview locale isn't a project locale, editing: ",
            ),
            items: sameLocale(messagesLocale, previewLocale) ? [] : [messagesLocale],
        },
    ]
    if (error) {
        rows.push({
            label: t("campaign.template.email.editor.messages.invalid", "Invalid messages: "),
            items: [error],
        })
    } else {
        rows.push(
            {
                label: t(
                    "campaign.template.email.editor.messages.undefinedKeys",
                    "Used by the template but in no locale: ",
                ),
                items: issues.undefinedKeys,
            },
            {
                label: t(
                    "campaign.template.email.editor.messages.missingKeys",
                    "Missing here, these fall back: ",
                ),
                items: issues.missingKeys.flatMap(({ key, fallback }) =>
                    fallback ? [`${key} → ${fallback}`] : [],
                ),
            },
            {
                label: t(
                    "campaign.template.email.editor.messages.missingKeysNoFallback",
                    "Missing here, with no locale to fall back to: ",
                ),
                items: issues.missingKeys.flatMap(({ key, fallback }) => (fallback ? [] : [key])),
            },
            {
                label: t(
                    "campaign.template.email.editor.messages.placeholderMismatches",
                    "Placeholders differ from other locales: ",
                ),
                items: issues.placeholderMismatches.map(
                    ({ key, locales }) => `${key} (${locales.join(", ")})`,
                ),
            },
            {
                label: t(
                    "campaign.template.email.editor.messages.unusedKeys",
                    "Not used by the template or its fields: ",
                ),
                items: issues.unusedKeys,
            },
        )
    }

    const shown = rows.filter((row) => row.items.length > 0)
    if (shown.length === 0) return null

    return (
        <div className="flex flex-col gap-1 max-h-24 overflow-y-auto px-3 py-2 bg-yellow-50 dark:bg-yellow-950/30 border-b border-yellow-200 dark:border-yellow-800 text-yellow-800 dark:text-yellow-200 text-xs">
            {shown.map((row) => (
                <div key={row.label} className="flex items-start gap-2">
                    <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                    <span>
                        {row.label}
                        <span className="font-mono">{row.items.join(", ")}</span>
                    </span>
                </div>
            ))}
        </div>
    )
}
