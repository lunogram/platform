package container

import (
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/nats"
)

func RunNATS(t *testing.T) string {
	t.Helper()

	// Matches docker-compose.deps.yml. Message schedules (pubsub.At) need
	// nats-server 2.12 or later.
	container, err := nats.Run(t.Context(), "nats:2.12",
		testcontainers.WithReuseByName(containerName("nats")),
	)
	require.NoError(t, err)

	connstr, err := container.ConnectionString(t.Context())
	require.NoError(t, err)

	return connstr
}
