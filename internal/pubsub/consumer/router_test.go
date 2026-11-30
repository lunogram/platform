package consumer

import (
	"context"
	"errors"
	"testing"

	"github.com/nats-io/nats.go/jetstream"
	"github.com/stretchr/testify/require"
)

type deliveredMsg struct {
	jetstream.Msg
	delivered uint64
}

func (m deliveredMsg) Metadata() (*jetstream.MsgMetadata, error) {
	return &jetstream.MsgMetadata{NumDelivered: m.delivered}, nil
}

func TestWithDelayedRetry(t *testing.T) {
	t.Parallel()

	failing := func(err error) HandlerFunc {
		return func(context.Context, jetstream.Msg) error { return err }
	}

	t.Run("delays a transient failure by its delivery's backoff", func(t *testing.T) {
		for delivery := 1; delivery <= len(DefaultBackOff)+2; delivery++ {
			err := WithDelayedRetry(failing(errors.New("database unavailable")))(t.Context(), deliveredMsg{delivered: uint64(delivery)})

			delayed, ok := IsDelayed(err)
			require.True(t, ok)
			require.Equal(t, DefaultBackOff[min(delivery, len(DefaultBackOff))-1], delayed.Delay)
		}
	})

	t.Run("leaves permanent failures and successes alone", func(t *testing.T) {
		err := WithDelayedRetry(failing(Permanentf("bad payload")))(t.Context(), deliveredMsg{delivered: 1})
		require.True(t, IsPermanent(err))
		_, delayed := IsDelayed(err)
		require.False(t, delayed)

		require.NoError(t, WithDelayedRetry(failing(nil))(t.Context(), deliveredMsg{delivered: 1}))
	})
}
