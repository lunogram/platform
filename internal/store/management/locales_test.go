package management

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestListLocaleKeysIncludesProjectLocale(t *testing.T) {
	t.Parallel()

	db := NewContainerStore(t)
	ctx := context.Background()
	projectID := createCampaignTestProject(t, ctx, db)

	// The default locale ("en") counts without a locale row.
	keys, err := db.ListLocaleKeys(ctx, projectID)
	require.NoError(t, err)
	require.Equal(t, []string{"en"}, keys)

	for _, key := range []string{"nl", "en"} {
		_, err = db.CreateLocale(ctx, Locale{ProjectID: projectID, Key: key, Label: key})
		require.NoError(t, err)
	}

	keys, err = db.ListLocaleKeys(ctx, projectID)
	require.NoError(t, err)
	require.Equal(t, []string{"en", "nl"}, keys)
}
