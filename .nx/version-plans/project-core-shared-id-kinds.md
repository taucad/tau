---
project-core: minor
---

`@taucad/project-core` declares three id kinds that several packages name, each on its own subpath. `@taucad/project-core/supplier-model-id` declares `SupplierModelId` with `supplierModelIdSchema`: one model, as the supplier that serves it names it, any characters, 1 to 256 of them. `@taucad/project-core/parameter-request-id` declares `ParameterRequestId` with `parameterRequestIdSchema`: one parameter operation, chosen by whoever proposes it, any characters, 1 to 256 of them. `@taucad/project-core/record-device-id` declares `RecordDeviceId` with `recordDeviceIdSchema`: one writer of a working copy's synced records, a lower-case UUID, the shape every build has minted and read from `.git/ops-devices.json`.
