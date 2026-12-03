import { useCallback, useEffect, useRef, useState } from "react"
import type { FormEvent, ReactNode } from "react"
import { Link, useSearchParams } from "react-router"
import { useTranslation } from "react-i18next"
import { CheckCircle2, Loader2, Terminal, XCircle } from "lucide-react"
import { toast } from "sonner"

import { oapiClient } from "@/oapi/client"
import { unwrap } from "@/oapi/unwrap"
import type { components } from "@/oapi/management.generated"
import { problemDetail } from "@/utils"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"

type CLILogin = components["schemas"]["CLILogin"]
type Project = components["schemas"]["Project"]
type Organization = components["schemas"]["AdminOrganization"]

type PageState =
    | { status: "enter" }
    | { status: "loading" }
    | { status: "ready"; login: CLILogin; projects: Project[]; organizations: Organization[] }
    | { status: "approved"; projectName: string }
    | { status: "declined" }
    | { status: "gone" }
    | { status: "error" }

// CliShell is the frame every state sits in, so the page does not jump around
// as it moves between them.
function CliShell({ children }: { children: ReactNode }) {
    return (
        <div className="min-h-screen bg-surface-soft px-5 py-16 sm:py-24">
            <Card className="mx-auto w-full max-w-md p-6">{children}</Card>
        </div>
    )
}

function Heading({
    icon,
    title,
    description,
}: {
    icon: ReactNode
    title: string
    description: string
}) {
    return (
        <div className="flex flex-col items-center gap-4 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-surface-muted text-ink-soft">
                {icon}
            </span>
            <div className="space-y-1.5">
                <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
                <p className="text-sm text-ink-soft">{description}</p>
            </div>
        </div>
    )
}

// allProjects reads every page of the admin's projects (the API returns at
// most 100 at a time), or null when a page fails.
async function allProjects(): Promise<Project[] | null> {
    const projects: Project[] = []
    for (;;) {
        const page = await oapiClient.GET("/api/admin/projects", {
            params: { query: { limit: 100, offset: projects.length } },
        })
        if (page.error !== undefined) {
            return null
        }
        projects.push(...page.data.results)
        if (page.data.results.length === 0 || projects.length >= page.data.total) {
            return projects
        }
    }
}

// CliLogin confirms a login a command-line tool started (RFC 8628 style): the
// tool shows a code and opens this page with it; approving here grants the tool
// an editor API key for the chosen project. Nothing is redeemed on render, so a
// link preview or a scanner opening the URL grants nothing.
export default function CliLogin() {
    const { t } = useTranslation()
    const [searchParams, setSearchParams] = useSearchParams()
    const code = searchParams.get("code") ?? ""

    const [state, setState] = useState<PageState>(
        code ? { status: "loading" } : { status: "enter" },
    )
    const [typed, setTyped] = useState("")
    const [projectId, setProjectId] = useState("")
    const [deciding, setDeciding] = useState<"approve" | "decline" | "switch" | null>(null)

    // The code the latest load is for. A slower load for a code the URL has
    // since moved away from must not replace what is on screen.
    const loading = useRef(code)

    const load = useCallback(async () => {
        loading.current = code
        if (!code) {
            setState({ status: "enter" })
            return
        }
        setState({ status: "loading" })

        let next: PageState
        try {
            const [login, projects, organizations] = await Promise.all([
                oapiClient.GET("/api/admin/cli-logins/{userCode}", {
                    params: { path: { userCode: code } },
                }),
                allProjects(),
                oapiClient.GET("/api/admin/organizations"),
            ])
            if (login.response.status === 404) {
                next = { status: "gone" }
            } else if (
                login.error !== undefined ||
                projects === null ||
                organizations.error !== undefined
            ) {
                next = { status: "error" }
            } else {
                next = {
                    status: "ready",
                    login: login.data,
                    projects,
                    organizations: organizations.data.results,
                }
            }
        } catch {
            next = { status: "error" }
        }
        if (loading.current !== code) {
            return
        }
        if (next.status === "ready") {
            const { projects } = next
            setProjectId((current) => current || (projects.length === 1 ? projects[0].id : ""))
        }
        setState(next)
    }, [code])

    useEffect(() => {
        load()
    }, [load])

    const submitCode = (event: FormEvent) => {
        event.preventDefault()
        const value = typed.trim()
        if (value) {
            setSearchParams({ code: value })
        }
    }

    // The projects listed are the active organization's, so an admin in
    // several picks the organization first. The active organization scopes
    // almost everything, so like the workspace switcher this reloads the page
    // (the code is in the URL) rather than leave the rest of the console with
    // the previous organization's state.
    const switchOrganization = async (organizationId: string) => {
        setDeciding("switch")
        try {
            unwrap(
                await oapiClient.POST("/api/admin/active-organization", {
                    body: { organization_id: organizationId },
                }),
            )
            window.location.reload()
        } catch (err) {
            toast.error(
                problemDetail(err) ??
                    t("cli_login_switch_failed", "Couldn't switch the organization."),
            )
            setDeciding(null)
        }
    }

    // Both decisions name the login that is on screen, never whatever the URL
    // says now: the admin approves the tool they looked at.
    const approve = async (login: CLILogin, projects: Project[]) => {
        setDeciding("approve")
        try {
            unwrap(
                await oapiClient.POST("/api/admin/cli-logins/{userCode}/approve", {
                    params: { path: { userCode: login.user_code } },
                    body: { project_id: projectId },
                }),
            )
            const project = projects.find((p) => p.id === projectId)
            setState({ status: "approved", projectName: project?.name ?? "" })
        } catch (err) {
            toast.error(
                problemDetail(err) ?? t("cli_login_approve_failed", "Couldn't approve the login."),
            )
        } finally {
            setDeciding(null)
        }
    }

    const decline = async (login: CLILogin) => {
        setDeciding("decline")
        try {
            unwrap(
                await oapiClient.POST("/api/admin/cli-logins/{userCode}/decline", {
                    params: { path: { userCode: login.user_code } },
                }),
            )
            setState({ status: "declined" })
        } catch (err) {
            toast.error(
                problemDetail(err) ?? t("cli_login_decline_failed", "Couldn't decline the login."),
            )
        } finally {
            setDeciding(null)
        }
    }

    if (state.status === "loading") {
        return (
            <CliShell>
                <div className="flex justify-center py-16">
                    <Loader2 className="h-6 w-6 animate-spin text-ink-soft" />
                </div>
            </CliShell>
        )
    }

    if (state.status === "enter") {
        return (
            <CliShell>
                <form className="space-y-6" onSubmit={submitCode}>
                    <Heading
                        icon={<Terminal className="h-5 w-5" strokeWidth={1.5} />}
                        title={t("cli_login_enter_title", "Sign in a command-line tool")}
                        description={t(
                            "cli_login_enter_description",
                            "Enter the code your terminal shows.",
                        )}
                    />
                    <Input
                        autoFocus
                        autoComplete="off"
                        aria-label={t("cli_login_code", "Code")}
                        placeholder="BDFG-HJKL"
                        className="text-center font-mono uppercase tracking-widest"
                        value={typed}
                        onChange={(event) => setTyped(event.target.value)}
                    />
                    <Button type="submit" className="w-full" disabled={!typed.trim()}>
                        {t("cli_login_continue", "Continue")}
                    </Button>
                </form>
            </CliShell>
        )
    }

    if (state.status === "ready") {
        return (
            <CliShell>
                <div className="space-y-6">
                    <Heading
                        icon={<Terminal className="h-5 w-5" strokeWidth={1.5} />}
                        title={t("cli_login_title", "Sign in a command-line tool")}
                        description={t("cli_login_description", {
                            defaultValue:
                                "{{client}} asks for an editor API key for one of your projects.",
                            client: state.login.client_name,
                        })}
                    />

                    <div className="space-y-1.5 text-center">
                        <p className="text-xs text-ink-soft">
                            {t("cli_login_compare", "Check that your terminal shows the same code")}
                        </p>
                        <code className="block rounded-lg border bg-surface-muted px-3 py-2.5 font-mono text-xl tracking-widest">
                            {state.login.user_code}
                        </code>
                    </div>

                    {state.organizations.length > 1 && (
                        <div className="space-y-1.5">
                            <label className="text-sm font-medium" htmlFor="cli-login-organization">
                                {t("cli_login_organization", "Organization")}
                            </label>
                            <Select
                                value={state.organizations.find((o) => o.is_active)?.id ?? ""}
                                onValueChange={switchOrganization}
                                disabled={deciding !== null}
                            >
                                <SelectTrigger id="cli-login-organization">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {state.organizations.map((organization) => (
                                        <SelectItem key={organization.id} value={organization.id}>
                                            {organization.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    )}

                    {state.projects.length === 0 ? (
                        <p className="text-center text-sm text-ink-soft">
                            {t(
                                "cli_login_no_projects",
                                "You have no projects yet. Create one first, then start the login again.",
                            )}
                        </p>
                    ) : (
                        <div className="space-y-1.5">
                            <label className="text-sm font-medium" htmlFor="cli-login-project">
                                {t("cli_login_project", "Project")}
                            </label>
                            <Select value={projectId} onValueChange={setProjectId}>
                                <SelectTrigger id="cli-login-project">
                                    <SelectValue
                                        placeholder={t("cli_login_pick_project", "Pick a project")}
                                    />
                                </SelectTrigger>
                                <SelectContent>
                                    {state.projects.map((project) => (
                                        <SelectItem key={project.id} value={project.id}>
                                            {project.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    )}

                    <div className="flex flex-col gap-2">
                        <Button
                            className="w-full"
                            disabled={!projectId || deciding !== null}
                            isLoading={deciding === "approve"}
                            onClick={() => approve(state.login, state.projects)}
                        >
                            {t("cli_login_approve", "Approve")}
                        </Button>
                        <Button
                            variant="outline"
                            className="w-full"
                            disabled={deciding !== null}
                            isLoading={deciding === "decline"}
                            onClick={() => decline(state.login)}
                        >
                            {t("cli_login_decline", "Decline")}
                        </Button>
                    </div>
                </div>
            </CliShell>
        )
    }

    if (state.status === "approved") {
        return (
            <CliShell>
                <Heading
                    icon={<CheckCircle2 className="h-5 w-5" strokeWidth={1.5} />}
                    title={t("cli_login_approved", "You can return to your terminal")}
                    description={t("cli_login_approved_description", {
                        defaultValue:
                            "The tool now has an editor API key for {{project}}. You can revoke it under Settings > Access.",
                        project: state.projectName,
                    })}
                />
            </CliShell>
        )
    }

    if (state.status === "declined") {
        return (
            <CliShell>
                <Heading
                    icon={<XCircle className="h-5 w-5" strokeWidth={1.5} />}
                    title={t("cli_login_declined", "Login declined")}
                    description={t(
                        "cli_login_declined_description",
                        "Nothing was granted. You can close this page.",
                    )}
                />
            </CliShell>
        )
    }

    if (state.status === "gone") {
        return (
            <CliShell>
                <div className="space-y-6">
                    <Heading
                        icon={<XCircle className="h-5 w-5" strokeWidth={1.5} />}
                        title={t("cli_login_gone", "This code is no longer valid")}
                        description={t(
                            "cli_login_gone_description",
                            "Codes expire after ten minutes and work once. Start the login in your terminal again.",
                        )}
                    />
                    <Button asChild variant="outline" className="w-full">
                        <Link to="/cli">{t("cli_login_enter_another", "Enter another code")}</Link>
                    </Button>
                </div>
            </CliShell>
        )
    }

    return (
        <CliShell>
            <div className="flex flex-col items-center gap-4 py-6 text-center">
                <p className="text-sm text-ink-soft">
                    {t("cli_login_load_failed", "Couldn't load this login.")}
                </p>
                <Button variant="outline" onClick={load}>
                    {t("retry", "Retry")}
                </Button>
            </div>
        </CliShell>
    )
}
