# Vibress cli

Operator CLI distribution and documentation · توزيع أداة الإدارة وتوثيقها

**Status:** Foundation draft; no independently released artifact.

Own distribution UX and compatibility information; Core packages/cli remains the only implementation.

Read the [CLI distribution contract](docs/DISTRIBUTION.md).

## Quick Start (English)

Install and run the official `@vibress/cli`:

```sh
npm install -g @vibress/cli
vibress install
```

- Default installation directory: **`~/vibress-instance`** (never overwrites `$HOME` or existing git repos).
- Default local URL: **`http://localhost:7777`** (Admin setup: **`http://localhost:7777/admin/setup`**).
- Multiple isolated installations are supported automatically via unique persisted `COMPOSE_PROJECT_NAME` values in each instance's `.env` (`--dir <path> --port <port>`).
- Retrieve the setup key later in an interactive local terminal only: `vibress setup-token --dir ~/vibress-instance`.
- Manage services: `vibress doctor`, `vibress status`, `vibress start`, `vibress stop`, `vibress restart`, `vibress logs`, `vibress backup`, `vibress uninstall` (preserves volumes by default).

> **Note:** Local evaluation is distinct from production deployment. `PRODUCTION_NO_GO`, `RISK_ACCEPTANCE_NONE`, and all existing holds remain in force.

## بالعربية — البدء السريع

```sh
npm install -g @vibress/cli
vibress install --lang ar
```

- مجلد التثبيت الافتراضي: **`~/vibress-instance`**.
- الرابط المحلي الافتراضي: **`http://localhost:7777`** (إعداد لوحة التحكم: **`http://localhost:7777/admin/setup`**).
- يدعم عدة تثبيتات معزولة تلقائيًا عبر `COMPOSE_PROJECT_NAME` فريد في ملف `.env` لكل تثبيت.
- لعرض مفتاح الإعداد لاحقًا في طرفية محلية تفاعلية فقط: `vibress setup-token --dir ~/vibress-instance`.

## Ecosystem

- [Core](https://github.com/vibress/vibress) — authoritative implementation and release assets.
- [Core releases](https://github.com/vibress/vibress/releases) — select an explicitly supported version.
- [Core self-hosting](https://github.com/vibress/docs/blob/main/guides/deployment/SELF_HOSTING.md)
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
