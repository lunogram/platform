package wasm

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/lunogram/platform/internal/config"
	"github.com/lunogram/platform/pkg/modules"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap/zaptest"
)

func TestLoadModule(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}

	type test struct {
		data    []byte
		cfg     config.WASM
		wantErr bool
		errMsg  string
	}

	defaultCfg := config.WASM{CallTimeout: 30 * time.Second}

	tests := map[string]test{
		"valid module": {
			data:    testProviderWASM,
			cfg:     defaultCfg,
			wantErr: false,
		},
		"invalid wasm bytes": {
			data:    []byte("not valid wasm"),
			cfg:     defaultCfg,
			wantErr: true,
			errMsg:  "failed to create plugin",
		},
		"empty wasm bytes": {
			data:    []byte{},
			cfg:     defaultCfg,
			wantErr: true,
			errMsg:  "failed to create plugin",
		},
	}

	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			logger := zaptest.NewLogger(t)
			module, err := LoadModule[modules.IntegrationManifest](t.Context(), test.data, test.cfg, logger)

			if test.wantErr {
				require.Error(t, err)
				assert.Contains(t, err.Error(), test.errMsg)
				return
			}

			require.NoError(t, err)
			defer module.Close(t.Context())

			manifest := module.Manifest()
			assert.NotEmpty(t, manifest.Metadata.ID)
		})
	}
}

func TestModuleManifest(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}

	module := loadTestProviderModule(t)
	defer module.Close(t.Context())

	manifest := module.Manifest()

	assert.Equal(t, "testprovider", manifest.Metadata.ID)
	assert.Equal(t, "Test Provider", manifest.Metadata.Title)
	assert.Equal(t, "1.0.0", manifest.Version)
	require.NotEmpty(t, manifest.Capabilities)

	var providerSpec modules.ProviderSpec
	err := json.Unmarshal(manifest.Capabilities[0].Spec, &providerSpec)
	require.NoError(t, err)
	assert.Contains(t, providerSpec.Channels, modules.ChannelEmail)
	assert.Contains(t, providerSpec.Channels, modules.ChannelSMS)
	assert.Contains(t, providerSpec.Channels, modules.ChannelPush)
}

func TestModuleCall(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}

	module := loadTestProviderModule(t)
	defer module.Close(t.Context())

	type test struct {
		fn      string
		input   []byte
		wantErr bool
	}

	tests := map[string]test{
		"manifest function": {
			fn:      "manifest",
			input:   nil,
			wantErr: false,
		},
		"non-existent function": {
			fn:      "does_not_exist",
			input:   nil,
			wantErr: true,
		},
	}

	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			code, output, err := module.Call(t.Context(), test.fn, test.input)

			if test.wantErr {
				require.Error(t, err)
				return
			}

			require.NoError(t, err)
			assert.Equal(t, uint32(0), code)
			assert.NotEmpty(t, output)
		})
	}
}

func TestModuleCallWithTimeout(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}

	cfg := config.WASM{
		CallTimeout: 5 * time.Second,
	}

	logger := zaptest.NewLogger(t)
	module, err := LoadModule[modules.IntegrationManifest](t.Context(), testProviderWASM, cfg, logger)
	require.NoError(t, err)
	defer module.Close(t.Context())

	code, output, err := module.Call(t.Context(), "manifest", nil)
	require.NoError(t, err)
	assert.Equal(t, uint32(0), code)
	assert.NotEmpty(t, output)
}

func TestModuleCallWithContextDeadline(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}

	module := loadTestProviderModule(t)
	defer module.Close(t.Context())

	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()

	code, output, err := module.Call(ctx, "manifest", nil)
	require.NoError(t, err)
	assert.Equal(t, uint32(0), code)
	assert.NotEmpty(t, output)
}

// A module is shared by every consumer goroutine in the process, so concurrent
// calls must neither corrupt each other nor leave the module unusable.
func TestModuleCallConcurrent(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}

	module := loadTestProviderModule(t)
	defer module.Close(t.Context())

	_, want, err := module.Call(t.Context(), "manifest", nil)
	require.NoError(t, err)

	const workers, calls = 16, 8
	errs := make(chan error, workers*calls)
	var wg sync.WaitGroup
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range calls {
				code, got, err := module.Call(t.Context(), "manifest", nil)
				switch {
				case err != nil:
					errs <- err
				case code != 0:
					errs <- fmt.Errorf("exit code %d", code)
				case !bytes.Equal(got, want):
					errs <- fmt.Errorf("output mismatch: %q", got)
				}
			}
		}()
	}
	wg.Wait()
	close(errs)

	for err := range errs {
		t.Error(err)
	}
}

func TestModuleClose(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}

	module := loadTestProviderModule(t)

	module.Close(t.Context())

	_, _, err := module.Call(t.Context(), "manifest", nil)
	assert.Error(t, err)
}

func TestModuleCloseWithCanceledContext(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}

	module := loadTestProviderModule(t)

	canceledCtx, cancel := context.WithCancel(t.Context())
	cancel()

	module.Close(canceledCtx)

	_, _, err := module.Call(t.Context(), "manifest", nil)
	assert.Error(t, err)
}

func TestCompilePlugin(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}

	type test struct {
		data    []byte
		wantErr bool
	}

	tests := map[string]test{
		"valid wasm": {
			data:    testProviderWASM,
			wantErr: false,
		},
		"invalid wasm": {
			data:    []byte("invalid"),
			wantErr: true,
		},
	}

	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			logger := zaptest.NewLogger(t)
			plugin, err := CompilePlugin(t.Context(), test.data, logger)

			if test.wantErr {
				require.Error(t, err)
				return
			}

			require.NoError(t, err)
			defer plugin.Close(t.Context())
			assert.NotNil(t, plugin)
		})
	}
}

func loadTestProviderModule(t *testing.T) *Module[modules.IntegrationManifest] {
	t.Helper()

	logger := zaptest.NewLogger(t)
	cfg := config.WASM{CallTimeout: 30 * time.Second}
	module, err := LoadModule[modules.IntegrationManifest](t.Context(), testProviderWASM, cfg, logger)
	require.NoError(t, err)

	return module
}
