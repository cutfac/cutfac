# Objective-C ABI subset for Cutfac

Cutfac desktop maintainers own this workspace package. It is an extract of
[Blood v0.0.22](https://github.com/anomalyco/blood/tree/0d07ddcf89721ce27cff19f8a346029fc0f28937/pkg/objc)
(`0d07ddcf89721ce27cff19f8a346029fc0f28937`, MIT, © 2026 Anomaly; see
[LICENSE](LICENSE)). The original `pkg/objc` package lock digest was
`blake3:9f8e7f918dbb615251dd5bb8f165d82ffb7492c7c6e02a16a8bd43fad2d0d489`.

`objc.blood` combines `ObjcSel` from `pkg/objc/objc.blood` with `BlockRaw`,
`ObjcBlock`, `BlockRuntimeSeal`, `BlockSys`, `BlockRuntime`, `DarwinBlockRuntime`
and `block_release` from `pkg/objc/block.blood`. The workspace manifest allows
only `_Block_copy` and `_Block_release` and links Foundation on macOS.

Blood 0.0.22 ships these declarations together with a class builder. Seven
unused class-builder helpers require unsafe authority during a workspace-wide
check. Cutfac needs neither those helpers nor that authority. Keeping only the
declarations used by desktop lets the whole workspace be checked normally.

## Updating Blood

First check for a compatible upstream package with the same narrow permissions.
If one exists, replace this member and both dependency edges with it. Otherwise
compare the declarations above with the new pinned sources, including the
compiler's handling of `objc.ObjcBlock`. Preserve the nominal names, transparent
layout, private raw fields, linear block ownership, copyable selector and private
runtime seal. Review changes to the ABI and permissions separately. Refresh the
revision, digest and license here; include the MIT notice in distributions.

From the repository root on macOS, with the matching toolchain and dependencies
available locally:

```sh
export BLOOD_OFFLINE=1
blood pkg lock --offline
blood check --all-errors --format=compact
blood test --engine native packages/desktop/dictation_tests.blood \
  packages/desktop/apple_tests.blood packages/desktop/objc_binding_tests.blood
blood lint packages/objc packages/desktop packages/cli
blood build cutfac.main -o ./target/cutfac
```

The dictation fixture suspends a Foundation operation queue, releases the
original block, then verifies delivery from the queue's retained copy. Keep
this headless test at the consumer boundary: invoking the block through the
queue here would require additional Objective-C symbols.
