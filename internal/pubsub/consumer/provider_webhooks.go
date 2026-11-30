package consumer

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/lunogram/platform/internal/pubsub"
	"github.com/lunogram/platform/internal/pubsub/schemas"
	"github.com/lunogram/platform/internal/store/subjects"
	"github.com/nats-io/nats.go/jetstream"
	"go.uber.org/zap"
)

// ProviderWebhooksMaxDeliver bounds how long an event waits for the mapping
// of its provider message ID. A provider can deliver a webhook before the
// mapping of the send that produced the ID is recorded, so an unresolved event
// is redelivered after each DefaultBackOff delay, about 13 minutes in all,
// before it is dropped.
var ProviderWebhooksMaxDeliver = DefaultMaxDeliver

// errProviderMessageUnresolved reports a provider message ID with no mapping
// yet.
var errProviderMessageUnresolved = errors.New("provider message ID not recorded yet")

// ProviderMessagesHandler records the mapping from the ID a provider returned
// for a send to the inbox message it delivered. A storage failure is retried
// after the DefaultBackOff delay, so a short outage cannot use up the
// deliveries.
func ProviderMessagesHandler(logger *zap.Logger, usrs *subjects.State) HandlerFunc {
	return WithDelayedRetry(func(ctx context.Context, msg jetstream.Msg) error {
		var mapping schemas.ProviderMessageSent
		if err := json.Unmarshal(msg.Data(), &mapping); err != nil {
			logger.Error("failed to unmarshal provider message mapping", zap.Error(err))
			return Permanent(err)
		}

		if err := recordProviderMessage(ctx, usrs, mapping); err != nil {
			logger.Error("failed to record provider message ID", zap.Error(err), zap.String("provider_message_id", mapping.ProviderMessageID))
			return err
		}
		return nil
	})
}

func recordProviderMessage(ctx context.Context, usrs *subjects.State, mapping schemas.ProviderMessageSent) error {
	switch {
	case mapping.ProviderMessageID == "":
		return Permanentf("provider message mapping has no provider message ID")
	case mapping.UserInboxMessageID != uuid.Nil && mapping.OrganizationInboxMessageID == uuid.Nil:
		return usrs.RecordUserProviderMessage(ctx, mapping.ProjectID, mapping.ProviderID, mapping.ProviderMessageID, mapping.UserInboxMessageID)
	case mapping.OrganizationInboxMessageID != uuid.Nil && mapping.UserInboxMessageID == uuid.Nil:
		return usrs.RecordOrganizationProviderMessage(ctx, mapping.ProjectID, mapping.ProviderID, mapping.ProviderMessageID, mapping.OrganizationInboxMessageID)
	default:
		return Permanentf("provider message mapping %q must name exactly one inbox message", mapping.ProviderMessageID)
	}
}

// ProviderWebhooksHandler consumes provider webhook events, correlates each
// with the inbox message it reports on, and records it as an event of that
// message's user or organization. Failures are retried after the
// DefaultBackOff delay.
func ProviderWebhooksHandler(logger *zap.Logger, usrs *subjects.State, pub pubsub.Publisher) HandlerFunc {
	h := &providerWebhooks{logger: logger, usrs: usrs, pub: pub}

	return WithDelayedRetry(func(ctx context.Context, msg jetstream.Msg) error {
		var event schemas.ProviderWebhookEvent
		if err := json.Unmarshal(msg.Data(), &event); err != nil {
			logger.Error("failed to unmarshal provider webhook event", zap.Error(err))
			return Permanent(err)
		}

		return h.handle(ctx, event, deliveryCount(msg))
	})
}

type providerWebhooks struct {
	logger *zap.Logger
	usrs   *subjects.State
	pub    pubsub.Publisher
}

// handle processes delivery number delivery (starting at 1) of event.
func (h *providerWebhooks) handle(ctx context.Context, event schemas.ProviderWebhookEvent, delivery int) error {
	logger := h.logger.With(
		zap.Stringer("project_id", event.ProjectID),
		zap.Stringer("provider_id", event.ProviderID),
		zap.String("event_name", event.EventName),
		zap.String("provider_message_id", event.MessageID),
	)

	inboxMessageID := event.InboxMessageID
	if inboxMessageID == uuid.Nil {
		if event.MessageID == "" {
			return Permanentf("provider webhook event %s identifies no message", event.EventName)
		}

		id, err := h.usrs.LookupProviderMessage(ctx, event.ProjectID, event.ProviderID, event.MessageID)
		if errors.Is(err, sql.ErrNoRows) {
			if delivery >= ProviderWebhooksMaxDeliver {
				// Either the mapping was never recorded or the message was not
				// sent through Lunogram, e.g. by another application sharing
				// the provider account.
				logger.Warn("dropping provider webhook event for an unknown provider message ID")
				return nil
			}
			return RetryAfter(errProviderMessageUnresolved, backOffDelay(delivery))
		}
		if err != nil {
			return fmt.Errorf("lookup provider message: %w", err)
		}
		inboxMessageID = id
	}

	message, err := h.inboxMessage(ctx, inboxMessageID)
	if errors.Is(err, sql.ErrNoRows) {
		logger.Warn("dropping provider webhook event for a deleted inbox message", zap.Stringer("inbox_message_id", inboxMessageID))
		return nil
	}
	if err != nil {
		return fmt.Errorf("load inbox message %s: %w", inboxMessageID, err)
	}

	// The project comes from the webhook URL. A module that echoed back an
	// inbox message ID from another project must not write into it.
	if message.ProjectID != event.ProjectID {
		return Permanentf("inbox message %s does not belong to project %s", message.ID, event.ProjectID)
	}

	// The provider's payload is kept under its own key so it cannot
	// overwrite the fields describing the inbox message.
	details := inboxEventDetails{
		Data: map[string]any{
			"provider_id":         event.ProviderID.String(),
			"provider_module":     event.Module,
			"provider_message_id": event.MessageID,
			"provider_data":       event.Data,
		},
		OccurredAt: providerEventTime(event.Timestamp, time.Now()),
	}
	if event.ID != "" {
		// A redelivery after the publish, e.g. when the ack is lost, must
		// not record the event twice.
		details.MsgID = "provider-event:" + event.ID
	}

	return publishInboxEvent(ctx, h.pub, message, event.EventName, details)
}

// providerEventTime returns when the provider says an event happened. A
// missing or unparsable timestamp, or one after now, yields nil, recording the
// event as happening when it is processed.
func providerEventTime(timestamp string, now time.Time) *time.Time {
	occurredAt, err := time.Parse(time.RFC3339Nano, timestamp)
	if err != nil || occurredAt.After(now) {
		return nil
	}
	return &occurredAt
}

// inboxMessage loads an inbox message that may belong to a user or an
// organization.
func (h *providerWebhooks) inboxMessage(ctx context.Context, id uuid.UUID) (*subjects.InboxMessage, error) {
	message, err := h.usrs.GetUserInboxMessageByID(ctx, id)
	if !errors.Is(err, sql.ErrNoRows) {
		return message, err
	}
	return h.usrs.GetOrganizationInboxMessageByID(ctx, id)
}
