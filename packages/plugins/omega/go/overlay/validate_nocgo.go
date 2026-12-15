// Build overlay for omega-core backend/wgsl/validate.go at the pinned commit.
//
// Upstream's file calls internal/fidget (cgo: naga through Rust) to validate WGSL on the CPU. That single import is
// what stops backend/wgsl, and so every compile-only program, from building with CGO_ENABLED=0. The compile-only Tau
// worker never validates in-process (the host validates the envelope), so this stub reports "not available".
// scripts/prepare-omega-worker.mts maps it over the module-cache path of the upstream file with `go build -overlay`;
// the upstream tree is never edited. Remove it when upstream puts validate.go behind `//go:build cgo`.
package wgsl

import "errors"

// ErrNoValidator is returned by Validate and ValidateFragment in a build without cgo.
var ErrNoValidator = errors.New("wgsl: CPU validation needs the cgo build")

// Validate is unavailable without cgo.
func Validate(wgslSrc string) error { return ErrNoValidator }

// ValidateFragment is unavailable without cgo.
func ValidateFragment(fragment string) error { return ErrNoValidator }
