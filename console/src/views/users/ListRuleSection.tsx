import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { RefreshCw } from "lucide-react"
import type { DynamicList, Rule } from "../../types"
import RuleBuilder from "./rules/RuleBuilder"
import { Button } from "@/components/ui/button"

interface ListRuleSectionProps {
    list: DynamicList
    isSaving: boolean
    /** @returns the saved list, or null when the save failed. */
    onRuleSave: (rule: Rule) => Promise<DynamicList | null>
    /** Called with whether the rule has edits that are not saved yet. */
    onDirtyChange?: (dirty: boolean) => void
}

/** The rule editor of a dynamic list. Edits stay local until saved. */
export function ListRuleSection({
    list,
    isSaving,
    onRuleSave,
    onDirtyChange,
}: ListRuleSectionProps) {
    const { t } = useTranslation()
    // Display draft_rule if available, otherwise fall back to published rule.
    // Only unsaved edits are kept here; without any, the editor shows the list
    // as cached, so it follows a refetch.
    const savedRule = list.draft_rule ?? list.rule
    const [edited, setEdited] = useState<Rule | null>(null)
    const rule = edited ?? savedRule
    const hasLocalEdits = edited !== null
    const onSetRule = (rule: Rule) => {
        setEdited(rule)
        onDirtyChange?.(true)
    }

    // The latest edits, to tell whether the rule was edited again while a save ran.
    const editedRef = useRef(edited)
    editedRef.current = edited

    const save = async () => {
        if (!rule) return
        const submitted = edited
        const saved = await onRuleSave(rule)
        // A failed save keeps the edits, and the page keeps blocking navigation.
        // The saved list is cached by now, so clearing the edits shows it.
        if (!saved || editedRef.current !== submitted) return
        setEdited(null)
        onDirtyChange?.(false)
    }

    return (
        <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                    <h3 className="text-base font-semibold">{t("rules")}</h3>
                    <p className="text-sm text-muted-foreground">
                        {t(
                            "rules_description",
                            "Define conditions to dynamically include users in this list.",
                        )}
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    {hasLocalEdits && (
                        <span className="text-xs text-amber-600 dark:text-amber-500">
                            {t("unsaved_changes", "Unsaved changes")}
                        </span>
                    )}
                    <Button size="sm" onClick={save} disabled={isSaving || !rule}>
                        {isSaving ? <RefreshCw className="mr-2 h-3.5 w-3.5 animate-spin" /> : null}
                        {t("rules_save")}
                    </Button>
                </div>
            </div>
            <div className="rounded-lg border bg-card p-4">
                {rule && <RuleBuilder rule={rule} setRule={onSetRule} />}
            </div>
        </div>
    )
}
