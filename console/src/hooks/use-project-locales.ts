import { useMemo } from "react"
import { queryOptions, useQuery } from "@tanstack/react-query"
import api from "@/api"
import { resolveLocaleName } from "@/components/locale/locales"
import type { Locale, LocaleOption, Project } from "@/types"
import type { UUID } from "@/types/common"

// The API caps list requests at 100 items, so this is every locale a
// project can realistically have. Use it everywhere locales are listed so
// pickers never disagree about which locales exist.
export const PROJECT_LOCALES_LIMIT = 100

export async function fetchProjectLocales(projectId: UUID): Promise<Locale[]> {
    const result = await api.locales.search(projectId, { limit: PROJECT_LOCALES_LIMIT })
    return result.results ?? []
}

export function projectLocalesQuery(projectId: UUID) {
    return queryOptions({
        queryKey: ["projects", projectId, "locales"],
        queryFn: () => fetchProjectLocales(projectId),
    })
}

// One empty list while loading, so callers can depend on the result.
const NO_LOCALES: Locale[] = []

/** @returns the project's locales, shared by every caller through the query cache. */
export function useProjectLocales(projectId: UUID): Locale[] {
    const { data } = useQuery(projectLocalesQuery(projectId))
    return data ?? NO_LOCALES
}

/**
 * @returns the locales, with the project's default locale added when it has no
 * locale row of its own (compared case-insensitively). The API counts the
 * default as available either way, e.g. for campaign messages.
 */
export function withDefaultLocale(locales: Locale[], defaultLocale: string): LocaleOption[] {
    const lower = defaultLocale.toLowerCase()
    if (!defaultLocale || locales.some((l) => l.key.toLowerCase() === lower)) return locales
    return [{ key: defaultLocale, label: resolveLocaleName(defaultLocale) }, ...locales]
}

/**
 * @returns the locales a campaign can render in: the project's locales and
 * its default locale, which is always available.
 */
export function useAvailableLocales(project: Pick<Project, "id" | "locale">): LocaleOption[] {
    const locales = useProjectLocales(project.id)
    return useMemo(() => withDefaultLocale(locales, project.locale), [locales, project.locale])
}
