import { useCallback, useContext, useMemo, useState } from "react"
import { t } from "i18next"
import { toast } from "sonner"
import { CampaignContext, ProjectContext, TemplateContext } from "@/contexts"
import { useProjectLocales } from "@/hooks/use-project-locales"
import {
    localeChain,
    messagesForLocale,
    resolveLocale,
    resolveMessages,
    unflattenMessages,
} from "@/lib/messages"
import type { CampaignMessages, Locale } from "@/types"
import { saveWith, type SaveStep } from "../../../contexts"
import { useUpdateCampaign } from "../../../../queries"
import {
    findMessageIssues,
    parseLocaleMessages,
    sameMessages,
    setLocaleMessages,
    type MessageIssues,
} from "../messagesValidation"

interface UseCampaignMessagesOptions {
    /** The template code being edited, checked for `t("key")` calls. */
    code: string
    /** The preview props as edited in props.json. */
    previewProps: Record<string, unknown>
}

export interface UseCampaignMessagesResult {
    /** The locale messages.json shows and edits: the preview locale, or the project locale it falls back to. */
    messagesLocale: string
    /** The edited locale's messages as JSON, nested in groups. */
    messagesJson: string
    handleMessagesJsonChange: (value: string) => void
    /** Why the edited locale's JSON isn't valid messages, null when it is. */
    messagesError: string | null
    issues: MessageIssues
    projectLocales: Locale[]
    /** The locale the preview is rendered for. */
    previewLocale: string
    setPreviewLocale: (locale: string) => void
    /** The preview props with the resolved `locale` and `messages`, as a real send renders them. */
    renderProps: Record<string, unknown>
    /** Persists edited messages of every locale on the campaign. */
    save: SaveStep
}

/** A locale's messages.json as typed, kept while other locales are shown. */
interface Draft {
    locale: string
    json: string
    error: string | null
}

const NO_MESSAGES: CampaignMessages = {}

/**
 * Manages the campaign's messages in the email editor: editing one locale at a
 * time as JSON, checking it against the other locales and the template's code,
 * picking the preview locale, and resolving the messages the preview renders with.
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
    // Every locale's last valid messages, so the preview keeps rendering while
    // a locale's JSON is mid-edit.
    const [messages, setMessages] = useState<CampaignMessages>(stored)
    // The typed JSON per locale (lowercased key) once edited.
    const [drafts, setDrafts] = useState<Record<string, Draft>>({})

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
    const chain = useMemo(
        () => localeChain(previewLocale, project.locale),
        [previewLocale, project.locale],
    )
    // Messages are stored per project locale (or the project's default), so a
    // preview locale the project lacks edits the locale it falls back to.
    const messagesLocale = resolveLocale(chain, [...localeKeys, project.locale])
    const draft = drafts[messagesLocale.toLowerCase()]
    const messagesJson =
        draft?.json ??
        JSON.stringify(
            unflattenMessages(messagesForLocale(messages, messagesLocale) ?? {}),
            null,
            2,
        )

    const handleMessagesJsonChange = useCallback(
        (value: string) => {
            const parsed = parseLocaleMessages(value, messagesLocale)
            setDrafts((current) => ({
                ...current,
                [messagesLocale.toLowerCase()]: {
                    locale: messagesLocale,
                    json: value,
                    error: parsed.error,
                },
            }))
            if (parsed.error === null) {
                setMessages((current) =>
                    setLocaleMessages(current, messagesLocale, parsed.messages),
                )
            }
        },
        [messagesLocale],
    )

    const renderProps = useMemo(
        () => ({
            ...previewProps,
            locale: resolveLocale(chain, localeKeys),
            messages: unflattenMessages(resolveMessages(messages, chain)),
        }),
        [previewProps, chain, localeKeys, messages],
    )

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
        () =>
            findMessageIssues(messages, {
                locale: messagesLocale,
                defaultLocale: project.locale,
                code,
                references,
            }),
        [messages, messagesLocale, project.locale, code, references],
    )

    const save = useCallback<SaveStep>(async () => {
        const invalid = Object.values(drafts)
            .filter((d) => d.error !== null)
            .map((d) => d.locale)
        if (invalid.length > 0) {
            toast.error(
                t(
                    "campaign.template.email.editor.messages.invalid_save",
                    "Fix messages.json ({{locales}}) before saving",
                    { locales: invalid.join(", ") },
                ),
            )
            return { ok: false, reason: "failed" }
        }
        if (sameMessages(messages, stored)) {
            return { ok: true }
        }
        return saveWith(() => updateCampaign({ messages }))
    }, [drafts, messages, stored, updateCampaign])

    return {
        messagesLocale,
        messagesJson,
        handleMessagesJsonChange,
        messagesError: draft?.error ?? null,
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
