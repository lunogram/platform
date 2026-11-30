import { useCallback, useContext, useMemo, useState } from "react"
import { t } from "i18next"
import { toast } from "sonner"
import { CampaignContext, ProjectContext, TemplateContext } from "@/contexts"
import { useProjectLocales } from "@/hooks/use-project-locales"
import { localeChain, resolveLocale, resolveMessages } from "@/lib/messages"
import type { CampaignMessages, Locale } from "@/types"
import { saveWith, type SaveStep } from "../../../contexts"
import { useUpdateCampaign } from "../../../../queries"
import {
    findMessageIssues,
    parseMessages,
    sameMessages,
    type MessageIssues,
} from "../messagesValidation"

interface UseCampaignMessagesOptions {
    /** The template code being edited, checked for `t("key")` calls. */
    code: string
    /** The preview props as edited in props.json. */
    previewProps: Record<string, unknown>
}

export interface UseCampaignMessagesResult {
    messagesJson: string
    handleMessagesJsonChange: (value: string) => void
    /** Why messages.json isn't a valid messages map, null when it is. */
    messagesError: string | null
    issues: MessageIssues
    projectLocales: Locale[]
    /** The locale the preview is rendered for. */
    previewLocale: string
    setPreviewLocale: (locale: string) => void
    /** The preview props with the resolved `locale` and `messages`, as a real send renders them. */
    renderProps: Record<string, unknown>
    /** Persists edited messages on the campaign. */
    save: SaveStep
}

const NO_MESSAGES: CampaignMessages = {}

/**
 * Manages the campaign's messages in the email editor: editing them as JSON,
 * checking them against the project's locales and the template's code, picking
 * the preview locale, and resolving the messages the preview renders with.
 */
export function useCampaignMessages({
    code,
    previewProps,
}: UseCampaignMessagesOptions): UseCampaignMessagesResult {
    const [project] = useContext(ProjectContext)
    const [campaign] = useContext(CampaignContext)
    const [template] = useContext(TemplateContext)
    const projectLocales = useProjectLocales(project.id)
    const { mutateAsync: updateCampaign } = useUpdateCampaign()

    const stored = campaign.messages ?? NO_MESSAGES
    const [messagesJson, setMessagesJson] = useState(() => JSON.stringify(stored, null, 2))
    // The last valid messages, so the preview keeps rendering while the JSON is mid-edit.
    const [messages, setMessages] = useState<CampaignMessages>(stored)
    const [messagesError, setMessagesError] = useState<string | null>(null)

    const handleMessagesJsonChange = useCallback((value: string) => {
        setMessagesJson(value)
        const parsed = parseMessages(value)
        if (parsed.error === null) {
            setMessages(parsed.messages)
        }
        setMessagesError(parsed.error)
    }, [])

    // The preview follows the preview user's locale, else the template's. A
    // picked locale holds until that default changes, e.g. another user is picked.
    const user = previewProps.user as Record<string, unknown> | undefined
    const defaultLocale =
        typeof user?.locale === "string" && user.locale ? user.locale : template.locale
    const [picked, setPicked] = useState<{ basis: string; locale: string } | null>(null)
    const previewLocale = picked?.basis === defaultLocale ? picked.locale : defaultLocale
    const setPreviewLocale = useCallback(
        (locale: string) => setPicked({ basis: defaultLocale, locale }),
        [defaultLocale],
    )

    const localeKeys = useMemo(() => projectLocales.map((l) => l.key), [projectLocales])

    const renderProps = useMemo(() => {
        const chain = localeChain(previewLocale, project.locale)
        return {
            ...previewProps,
            locale: resolveLocale(chain, localeKeys),
            messages: resolveMessages(messages, chain),
        }
    }, [previewProps, previewLocale, project.locale, localeKeys, messages])

    // Keys may be used by Liquid fields (subject, preheader, ...) and by the
    // campaign's other templates too. This template's code is the one being edited.
    const references = useMemo(
        () =>
            campaign.templates.flatMap((tpl) =>
                collectStrings(
                    tpl.id === template.id && tpl.type === "email"
                        ? { ...tpl.data, code: undefined }
                        : tpl.data,
                ),
            ),
        [campaign.templates, template.id],
    )

    const issues = useMemo(
        () => findMessageIssues(messages, { projectLocales: localeKeys, code, references }),
        [messages, localeKeys, code, references],
    )

    const save = useCallback<SaveStep>(async () => {
        if (messagesError !== null) {
            toast.error(
                t(
                    "campaign.template.email.editor.messages.invalid_save",
                    "Fix messages.json before saving",
                ),
            )
            return { ok: false, reason: "failed" }
        }
        if (sameMessages(messages, stored)) {
            return { ok: true }
        }
        return saveWith(() => updateCampaign({ messages }))
    }, [messagesError, messages, stored, updateCampaign])

    return {
        messagesJson,
        handleMessagesJsonChange,
        messagesError,
        issues,
        projectLocales,
        previewLocale,
        setPreviewLocale,
        renderProps,
        save,
    }
}

/** @returns every string in the value, however deeply nested. */
function collectStrings(value: unknown): string[] {
    if (typeof value === "string") return [value]
    if (value === null || typeof value !== "object") return []
    return Object.values(value).flatMap(collectStrings)
}
