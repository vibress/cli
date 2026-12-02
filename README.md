# Vibress cli

Operator CLI distribution and documentation · توزيع أداة الإدارة وتوثيقها

**Status:** Foundation draft; no independently released artifact.

Own distribution UX and compatibility information; Core packages/cli remains the only implementation.

Read the [CLI distribution contract](docs/DISTRIBUTION.md).

## Ecosystem

- [Core](https://github.com/vibress/vibress) — authoritative implementation and release assets.
- [Core releases](https://github.com/vibress/vibress/releases) — select an explicitly supported version.
- [Core self-hosting](https://github.com/vibress/vibress/blob/main/docs/deployment/SELF_HOSTING.md)
- [Security reporting](SECURITY.md) · [Contributing](CONTRIBUTING.md)

No download URL, package name, install command or compatibility claim is advertised as available until the corresponding artifact has been authorized and verified. This repository foundation does not authorize publication.

## بالعربية

توزيع أداة الإدارة وتوثيقها. هذا المستودع في مرحلة التأسيس؛ لا يمثل إصدارًا متاحًا للتثبيت. المصدر الأساسي للتنفيذ والإصدارات هو مستودع Core.

## License

Proposed MIT license: see [LICENSE.proposed](LICENSE.proposed). Adoption and publication require the repository owner's decision.

## Operator distribution design

See the [English delivery and acceptance contract](docs/DELIVERY.md) and
[عقد التوزيع بالعربية](docs/DELIVERY.ar.md). These describe a proposed,
version-pinned distribution built by Core, not a published CLI.

## Packaging and local staging (preview)

The standard-library Python helper packages an independently built Core CLI
and stages a locally supplied archive with an independently approved digest.
It does not publish, download, or execute an artifact, nor activate a global
command. See [packaging and staging](docs/PACKAGING.md) or
[دليل التحزيم والتجهيز](docs/PACKAGING.ar.md). Node.js 24+ is required by the
launcher; Python 3.11+ is required for packaging and staging. Real Core
artifact validation and release authorization remain outstanding.

## Local CLI selection (preview)

Use [the lifecycle guide](docs/LIFECYCLE.md) or [الدليل العربي](docs/LIFECYCLE.ar.md)
for private activation, switching, rollback and explicit invocation. The helper
revalidates staged bytes against an independently approved archive before
selection, stores active/previous metadata atomically, and never modifies a
Core deployment or global PATH. It is not a release authorization service.

## Explicit version smoke test (preview)

Before activation, use the [smoke test](docs/SMOKE.md) ([العربية](docs/SMOKE.ar.md)) to check an independently approved staged CLI without selecting it. Actual artifact and clean-host acceptance remain required.
