import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import { t } from "i18next"
import { toast } from "sonner"
import { CampaignContext, ProjectContext, TemplateContext } from "@/contexts"
import { useAvailableLocales } from "@/hooks/use-project-locales"
import {
    localeChain,
    messagesForLocale,
    resolveLocale,
    resolveMessages,
    unflattenMessages,
} from "@/lib/messages"
import type { CampaignMessages, LocaleMessages, LocaleOption } from "@/types"
import { saveWith, type SaveStep } from "../../../contexts"
import { useUpdateCampaign } from "../../../../queries"
import {
    findMessageIssues,
    findMessagesConflict,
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
    /**
     * Why the messages can't be saved, null when they can: the edited
     * locale's JSON is invalid, or the locales conflict with each other.
     */
    messagesError: string | null
    issues: MessageIssues
    /** The locales the campaign renders in: the project's, its default locale included. */
    projectLocales: LocaleOption[]
    /** The locale the preview is rendered for. */
    previewLocale: string
    setPreviewLocale: (locale: string) => void
    /** The preview props with the resolved `locale` and `messages`, as a real send renders them. */
    renderProps: Record<string, unknown>
    /** The latest render props, for compiles that run outside React's render cycle. */
    renderPropsRef: React.RefObject<Record<string, unknown>>
    /** Persists the locales edited here on the campaign, over its latest stored messages. */
    save: SaveStep
}

/** A locale edited in messages.json: the JSON as typed and its last valid messages. */
interface Draft {
    locale: string
    json: string
    error: string | null
    messages: LocaleMessages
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
    const projectLocales = useAvailableLocales(project)
    const { mutateAsync: updateCampaign } = useUpdateCampaign()

    // The stored messages with the locales edited here laid over them. Locales
    // not edited follow the campaign as it is refetched; an edited locale keeps
    // its last valid messages, so the preview renders while its JSON is mid-edit.
    const stored = campaign.messages ?? NO_MESSAGES
    const [drafts, setDrafts] = useState<Record<string, Draft>>({})
    const messages = useMemo(
        () =>
            Object.values(drafts).reduce(
                (merged, d) => setLocaleMessages(merged, d.locale, d.messages),
                stored,
            ),
        [drafts, stored],
    )
    const conflict = useMemo(() => findMessagesConflict(messages), [messages])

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
    // Messages are stored per available locale, so a preview locale the
    // project lacks edits the locale it falls back to.
    const messagesLocale = resolveLocale(chain, localeKeys)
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
            const key = messagesLocale.toLowerCase()
            setDrafts((current) => ({
                ...current,
                [key]: {
                    locale: messagesLocale,
                    json: value,
                    error: parsed.error,
                    messages:
                        parsed.messages ??
                        current[key]?.messages ??
                        messagesForLocale(stored, messagesLocale) ??
                        {},
                },
            }))
        },
        [messagesLocale, stored],
    )

    const renderProps = useMemo(
        () => ({
            ...previewProps,
            locale: resolveLocale(chain, localeKeys),
            messages: unflattenMessages(resolveMessages(messages, chain)),
        }),
        [previewProps, chain, localeKeys, messages],
    )
    // Keep a ref to the render props so BuilderCompileCheck reads them without re-renders.
    const renderPropsRef = useRef(renderProps)
    useEffect(() => {
        renderPropsRef.current = renderProps
    }, [renderProps])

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
        // Nothing edited here: leave the stored messages alone.
        if (Object.keys(drafts).length === 0) {
            return { ok: true }
        }
        const invalid = Object.values(drafts)
            .filter((d) => d.error !== null)
            .map((d) => d.locale)
        if (invalid.length > 0 || conflict !== null) {
            toast.error(
                invalid.length > 0
                    ? t(
                          "campaign.template.email.editor.messages.invalid_save",
                          "Fix messages.json ({{locales}}) before saving",
                          { locales: invalid.join(", ") },
                      )
                    : t(
                          "campaign.template.email.editor.messages.conflict_save",
                          "Fix messages.json before saving: {{reason}}",
                          { reason: conflict },
                      ),
            )
            return { ok: false, reason: "failed" }
        }
        const saved = sameMessages(messages, stored)
            ? { ok: true as const }
            : await saveWith(() => updateCampaign({ messages }))
        if (saved.ok) {
            // The campaign holds the submitted drafts now: retire them so its
            // later refetches show through. A draft edited while the request
            // was in flight is a new object and stays.
            setDrafts((current) =>
                Object.fromEntries(Object.entries(current).filter(([key, d]) => drafts[key] !== d)),
            )
        }
        return saved
    }, [drafts, conflict, messages, stored, updateCampaign])

    return {
        messagesLocale,
        messagesJson,
        handleMessagesJsonChange,
        messagesError: draft?.error ?? conflict,
        issues,
        projectLocales,
        previewLocale,
        setPreviewLocale,
        renderProps,
        renderPropsRef,
        save,
    }
}

/** @returns every string in the value, however deeply nested. */
function collectStrings(value: unknown): string[] {
    if (typeof value === "string") return [value]
    if (value === null || typeof value !== "object") return []
    return Object.values(value).flatMap(collectStrings)
}
