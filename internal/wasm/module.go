package wasm

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	extism "github.com/extism/go-sdk"
	"github.com/tetratelabs/wazero"
	"go.uber.org/zap"

	"github.com/lunogram/platform/internal/config"
	"github.com/lunogram/platform/pkg/modules"
)

// Module represents a loaded WASM module with its manifest.
//
// The module is compiled once and every Call runs on its own instance. An
// Extism plugin instance is not safe for concurrent use, and a module is
// shared by every goroutine in the process: concurrent calls on one instance
// corrupt the guest's linear memory, and a trapped instance stays broken for
// every call after it.
type Module[T modules.Manifest] struct {
	manifest T
	compiled *extism.CompiledPlugin
	exports  map[string]struct{}
	logger   *zap.Logger
	config   config.WASM
}

// Manifest returns the module's manifest.
func (m *Module[T]) Manifest() T {
	return m.manifest
}

// Call invokes a function on a fresh instance of the WASM module.
// Applies the configured CallTimeout to the context.
func (m *Module[T]) Call(ctx context.Context, fn string, input []byte) (uint32, []byte, error) {
	ctx, cancel := context.WithTimeout(ctx, m.config.CallTimeout)
	defer cancel()

	instance, err := m.instance(ctx)
	if err != nil {
		return 0, nil, err
	}
	defer instance.Close(context.WithoutCancel(ctx)) //nolint:errcheck

	return instance.CallWithContext(ctx, fn, input)
}

// FunctionExists checks if the WASM module exports a function with the given name.
func (m *Module[T]) FunctionExists(name string) bool {
	_, ok := m.exports[name]
	return ok
}

// Close releases the compiled module; calls made afterwards fail.
// Uses a separate context with timeout if the provided context is already canceled.
func (m *Module[T]) Close(ctx context.Context) {
	if ctx.Err() != nil {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
	}

	m.compiled.Close(ctx) //nolint:errcheck
}

func (m *Module[T]) instance(ctx context.Context) (*extism.Plugin, error) {
	return newInstance(ctx, m.compiled, m.logger)
}

// CompilePlugin compiles WASM bytes into an Extism plugin that can be
// instantiated any number of times, concurrently.
func CompilePlugin(ctx context.Context, wasm []byte, logger *zap.Logger) (*extism.CompiledPlugin, error) {
	manifest := extism.Manifest{
		AllowedHosts: []string{"*"},
		Wasm: []extism.Wasm{
			extism.WasmData{Name: "plugin", Data: wasm},
		},
	}

	compiled, err := extism.NewCompiledPlugin(ctx, manifest, extism.PluginConfig{EnableWasi: true}, nil)
	if err != nil {
		return nil, fmt.Errorf("failed to initialize plugin: %w", err)
	}

	if logger != nil {
		// TODO: store the logs inside the database or a log management system
		extism.SetLogLevel(extism.LogLevelTrace)
	}

	return compiled, nil
}

func newInstance(ctx context.Context, compiled *extism.CompiledPlugin, logger *zap.Logger) (*extism.Plugin, error) {
	instance, err := compiled.Instance(ctx, extism.PluginInstanceConfig{
		ModuleConfig: wazero.NewModuleConfig().WithSysWalltime(),
	})
	if err != nil {
		return nil, fmt.Errorf("failed to instantiate plugin: %w", err)
	}

	if logger != nil {
		instance.SetLogger(func(level extism.LogLevel, message string) {
			switch level {
			case extism.LogLevelTrace, extism.LogLevelDebug:
				logger.Debug(message)
			case extism.LogLevelInfo:
				logger.Info(message)
			case extism.LogLevelWarn:
				logger.Warn(message)
			case extism.LogLevelError:
				logger.Error(message)
			}
		})
	}

	return instance, nil
}

// LoadModule loads a WASM module and extracts its manifest.
func LoadModule[T modules.Manifest](ctx context.Context, data []byte, cfg config.WASM, logger *zap.Logger) (*Module[T], error) {
	compiled, err := CompilePlugin(ctx, data, logger)
	if err != nil {
		return nil, fmt.Errorf("failed to create plugin: %w", err)
	}

	manifest, exports, err := inspect[T](ctx, compiled, logger)
	if err != nil {
		compiled.Close(ctx) //nolint:errcheck
		return nil, err
	}

	return &Module[T]{
		manifest: manifest,
		compiled: compiled,
		exports:  exports,
		logger:   logger,
		config:   cfg,
	}, nil
}

// inspect reads the manifest and the exported function names from a
// throwaway instance of the compiled module.
func inspect[T modules.Manifest](ctx context.Context, compiled *extism.CompiledPlugin, logger *zap.Logger) (T, map[string]struct{}, error) {
	var manifest T

	instance, err := newInstance(ctx, compiled, logger)
	if err != nil {
		return manifest, nil, fmt.Errorf("failed to create plugin: %w", err)
	}
	defer instance.Close(ctx) //nolint:errcheck

	code, res, err := instance.CallWithContext(ctx, "manifest", nil)
	if err != nil {
		return manifest, nil, fmt.Errorf("failed to call manifest: %w", err)
	}

	if code != 0 {
		return manifest, nil, fmt.Errorf("manifest returned non-zero exit code: %d", code)
	}

	if err := json.Unmarshal(res, &manifest); err != nil {
		return manifest, nil, fmt.Errorf("failed to unmarshal manifest: %w", err)
	}

	functions := instance.Module().ExportedFunctions()
	exports := make(map[string]struct{}, len(functions))
	for name := range functions {
		exports[name] = struct{}{}
	}

	return manifest, exports, nil
}
