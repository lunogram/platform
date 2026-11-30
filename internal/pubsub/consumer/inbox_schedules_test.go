package consumer

import (
	"testing"
	"time"

	"github.com/cloudproud/graceful"
	"github.com/google/uuid"
	"github.com/lunogram/platform/internal/pubsub"
	"github.com/lunogram/platform/internal/pubsub/schemas"
	"github.com/nats-io/nats.go/jetstream"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap/zaptest"
)

// TestRateLimitedInboxRepublish covers the subjects the inbox handlers
// republish to with pubsub.At when a provider is rate limited. The delayed
// message must be accepted and then delivered to the subject's consumer.
//
// The streams are first created as they were before scheduling was enabled,
// so Bootstrap must also upgrade existing deployments.
func TestRateLimitedInboxRepublish(t *testing.T) {
	t.Parallel()

	jet := setupBootstrapTest(t)
	ctx := graceful.NewContext(t.Context())
	ns := testNamespace(t)

	for name, subjects := range map[string][]string{
		StreamUsers:         {"users.process.>", "users.schema.>", "users.inbox.>"},
		StreamOrganizations: {"organizations.process.>", "organizations.schema.>", "organizations.inbox.>"},
	} {
		for i, subject := range subjects {
			subjects[i] = ns.Subject(subject)
		}
		_, err := jet.CreateStream(ctx, jetstream.StreamConfig{
			Name:       ns.Stream(name),
			Subjects:   subjects,
			Discard:    jetstream.DiscardOld,
			MaxAge:     24 * time.Hour,
			Replicas:   1,
			Duplicates: time.Hour,
		})
		require.NoError(t, err)
	}

	require.NoError(t, Bootstrap(ctx, zaptest.NewLogger(t), jet, ns))

	pub := pubsub.NewPublisher(jet, string(ns))
	projectID := uuid.New()

	cases := []struct {
		stream   string
		consumer string
		subject  schemas.Subject
	}{
		{StreamUsers, ConsumerUserInboxProcess, schemas.UserInboxProcess(projectID)},
		{StreamUsers, ConsumerUserInboxDispatch, schemas.UserInboxDispatch(projectID)},
		{StreamOrganizations, ConsumerOrganizationInboxProcess, schemas.OrganizationInboxProcess(projectID)},
		{StreamOrganizations, ConsumerOrganizationInboxDispatch, schemas.OrganizationInboxDispatch(projectID)},
	}

	for _, tc := range cases {
		t.Run(string(tc.subject), func(t *testing.T) {
			require.NoError(t, pub.Publish(ctx, tc.subject, map[string]string{"retry": "rate-limited"}, pubsub.At(time.Now().Add(time.Second))))

			consumer, err := jet.Consumer(ctx, ns.Stream(tc.stream), ns.Consumer(tc.consumer))
			require.NoError(t, err)

			msg, err := consumer.Next(jetstream.FetchMaxWait(15 * time.Second))
			require.NoError(t, err, "the delayed message must reach the consumer")
			require.Equal(t, ns.Subject(string(tc.subject)), msg.Subject())
			require.JSONEq(t, `{"retry":"rate-limited"}`, string(msg.Data()))
			require.NoError(t, msg.Ack())
		})
	}
}
