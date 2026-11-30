import {
    isRouteErrorResponse,
    Navigate,
    useNavigate,
    useRevalidator,
    useRouteError,
} from "react-router"
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"

import "./ErrorPage.css"

const ErrorAlert = ({
    variant,
    title,
    actions,
    children,
}: {
    variant?: "default" | "destructive"
    title: string
    actions?: React.ReactNode
    children?: React.ReactNode
}) => {
    return (
        <section className="error-page">
            <Alert variant={variant}>
                <AlertTitle>{title}</AlertTitle>
                <AlertDescription>{children}</AlertDescription>
                {actions && <div className="mt-2 flex gap-2">{actions}</div>}
            </Alert>
        </section>
    )
}

export default function ErrorPage({ status = 500 }: { status?: number }) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const error = useRouteError() as any
    const navigate = useNavigate()
    const revalidator = useRevalidator()

    console.error(error)

    let message = ""
    if (isRouteErrorResponse(error)) {
        status = error.status
        message = error.data + ""
    }
    if (error?.response) {
        status = error.response.status
        message = error.response.data + ""
    }

    if (status === 401) {
        // in case the data router didn't catch this already
        return <Navigate to="/login" />
    }

    if (status === 403) {
        return <AccessDenied />
    }

    if (status === 404) {
        sessionStorage.clear()

        return (
            <ErrorAlert
                variant="default"
                title="Looks Like You're Lost!"
                actions={
                    <Button
                        onClick={async () => {
                            await navigate("/")
                        }}
                    >
                        Go Back
                    </Button>
                }
            >
                The page or resource you are looking for does not exist or has been moved.
            </ErrorAlert>
        )
    }

    return (
        <ErrorAlert
            variant="destructive"
            title={`Error [${status.toString()}]`}
            actions={
                // Runs the route's loaders again, e.g. after a failed request.
                <Button
                    disabled={revalidator.state === "loading"}
                    onClick={() => void revalidator.revalidate()}
                >
                    Retry
                </Button>
            }
        >
            {message}
        </ErrorAlert>
    )
}

export function AccessDenied() {
    return (
        <ErrorAlert
            variant="default"
            title="Access Denied"
            actions={
                <>
                    <Button
                        onClick={() => {
                            window.location.href = "/"
                        }}
                    >
                        Back
                    </Button>
                </>
            }
        >
            Additional permission is required in order to access this section. Please reach out to
            your administrator.
        </ErrorAlert>
    )
}
